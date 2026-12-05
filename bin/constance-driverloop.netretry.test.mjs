// constance-driverloop.netretry.test.mjs — goal 1.65's network-failure path,
// end to end through the real driver (constance.mjs drive) in makeWorld()
// scratch worlds with a fake `claude` on PATH and a fake home — no real
// agent, no real home, nothing inside the plugins folder.
//
//  World A: the first brain run prints "API Error: Can't reach the API server
//  (EAI_AGAIN)" and exits 1. The driver must log a network retry, back off
//  (CONSTANCE_NETRETRY_* shortened), run the step again, and the second run —
//  which ticks the item and reports — must finish the goal. The report file
//  and goal.report carry the good report, never the error text, and no
//  'failed' entry is logged.
//
//  World B: the brain ALWAYS dies on the same network error. With
//  CONSTANCE_NETRETRY_MAX=2 the driver retries twice, then the runs take the
//  ordinary failure path: three failures end the goal as "failed" — and the
//  error text is still never stored as the report.
//
//  World C: the brain SUCCEEDS and its report merely mentions EAI_AGAIN in
//  prose ("Done: added retry for EAI_AGAIN errors in the driver."). That is a
//  report, not a network failure: it is stored as the report, the goal
//  finishes, and no network retry is ever logged.
//
// Without the change both worlds fail: there is no network-retry note, the
// first error counts as an ordinary failure, and the 60 s failure sleep
// (CONSTANCE_FAIL_RETRY_MS didn't exist) keeps world B from reaching
// "failed" inside the timeout.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const CONSTANCE_DIR = (w) => path.join(w.tabs, "constance");
const pids = new Set();
const notePids = (w) => {
  try { const g = w.status().goal; if (g?.driverPid) pids.add(g.driverPid); if (g?.brainPid) pids.add(g.brainPid); } catch {}
  try { const n = Number(fs.readFileSync(path.join(CONSTANCE_DIR(w), "watcher.pid"), "utf8")); if (n) pids.add(n); } catch {}
};
const killAll = () => { for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} } } };
const reportPath = (w, id) => path.join(CONSTANCE_DIR(w), `report-${id}.txt`);
const reportText = (w, id) => { try { return fs.readFileSync(reportPath(w, id), "utf8"); } catch { return ""; } };
const netNotes = (w) => w.status().log.filter((e) => e.kind === "note" && /network error/i.test(e.text || ""));
const brainRuns = (w) => { try { return Number(fs.readFileSync(path.join(w.root, "claude-n"), "utf8").trim()) || 0; } catch { return 0; } };

function pinClaude(w) {
  const settingsFile = path.join(w.tabs, "settings.json");
  fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, "utf8")), constanceBrain: "claude" }));
}
const tune = (w, extra = {}) => {
  Object.assign(w.env, {
    CONSTANCE_NETRETRY_BASE_MS: "50", CONSTANCE_NETRETRY_CAP_MS: "100",
    CONSTANCE_NETRETRY_MAX: "4", CONSTANCE_FAIL_RETRY_MS: "50", CONSTANCE_WAIT_TICK_MS: "200",
    ...extra,
  });
};

// ---------------------------------------------------------------- world A
async function worldRetryThenOk() {
  const w = makeWorld("constance-netretry-ok-");
  try {
    pinClaude(w); tune(w);
    // Fake Constance: run 1 dies on the network error; run 2 ticks the item
    // and reports. Every invocation is counted.
    fs.writeFileSync(path.join(w.bin, "claude"), `#!/bin/bash
C="node ${w.CLI}"
n=$(cat "${w.root}/claude-n" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${w.root}/claude-n"
if [ "$n" -eq 1 ]; then
  echo "API Error: Can't reach the API server (EAI_AGAIN)"
  exit 1
fi
$C check 1 --note "done" >> "${w.root}/brain.out" 2>&1
echo "Report: recovered after the network error."
exit 0
`, { mode: 0o755 });
    const r = w.run("start", "--goal", "1. add one", "--dir", w.repo);
    assert.equal(r.status, 0, r.stderr);
    notePids(w);
    assert.ok(await w.until(() => netNotes(w).length >= 1, 30000),
      "a network retry was logged: " + JSON.stringify(w.status().log.slice(-8)));
    assert.ok(await w.until(() => w.status().goal?.status === "done", 60000),
      "the retried step finished the goal: " + JSON.stringify(w.status().goal));
    const g = w.status().goal;
    assert.equal(brainRuns(w), 2, "exactly two brain runs: the failed one and the retry");
    assert.ok(!w.status().log.some((e) => e.kind === "failed"), "no failure was logged for a network error");
    const rf = reportText(w, g.id);
    assert.match(rf, /recovered after the network error/, "report file has the good report");
    assert.ok(!rf.includes("EAI_AGAIN") && !/Can't reach the API server/.test(rf), "the error text is not the report");
    const stored = String(g.report || "");
    assert.ok(!stored.includes("EAI_AGAIN"), "goal.report is clean too");
    notePids(w);
  } finally {
    try { w.run("stop"); } catch {}
    killAll();
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// ---------------------------------------------------------------- world B
async function worldAlwaysNetFail() {
  const w = makeWorld("constance-netretry-fail-");
  try {
    pinClaude(w); tune(w, { CONSTANCE_NETRETRY_MAX: "2" });
    fs.writeFileSync(path.join(w.bin, "claude"), `#!/bin/bash
n=$(cat "${w.root}/claude-n" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${w.root}/claude-n"
echo "API Error: Can't reach the API server (EAI_AGAIN)"
exit 1
`, { mode: 0o755 });
    const r = w.run("start", "--goal", "1. add one", "--dir", w.repo);
    assert.equal(r.status, 0, r.stderr);
    notePids(w);
    assert.ok(await w.until(() => w.status().goal?.status === "failed", 45000),
      "the goal fails after the network retries run out: " + JSON.stringify(w.status().goal));
    const g = w.status().goal;
    assert.ok(g.failReason, "a failReason is recorded");
    // 2 network retries, then the cap: every further run is an ordinary
    // failure — 3 of them end the goal. 5 brain runs in all.
    assert.equal(netNotes(w).length, 2, "two network retries were logged: " + JSON.stringify(netNotes(w)));
    assert.equal(brainRuns(w), 5, "2 retries + 3 counted failures");
    assert.ok(w.status().log.some((e) => e.kind === "failed"), "the goal's failure was logged");
    const rf = reportText(w, g.id);
    assert.match(rf, /^Goal failed: repeated connectivity errors prevented the goal from completing\./,
      "the saved report uses the generic connectivity failure: " + rf);
    assert.ok(!rf.includes("EAI_AGAIN") && !/Can't reach the API server/.test(rf),
      "the network error text was never stored as the report");
    notePids(w);
  } finally {
    try { w.run("stop"); } catch {}
    killAll();
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// ---------------------------------------------------------------- world C
async function worldProseMention() {
  const w = makeWorld("constance-netretry-prose-");
  try {
    pinClaude(w); tune(w);
    // The one and only brain run ticks the item and reports success — with
    // EAI_AGAIN named in the report's prose.
    fs.writeFileSync(path.join(w.bin, "claude"), `#!/bin/bash
C="node ${w.CLI}"
n=$(cat "${w.root}/claude-n" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${w.root}/claude-n"
$C check 1 --note "done" >> "${w.root}/brain.out" 2>&1
echo "Done: added retry for EAI_AGAIN errors in the driver."
exit 0
`, { mode: 0o755 });
    const r = w.run("start", "--goal", "1. add one", "--dir", w.repo);
    assert.equal(r.status, 0, r.stderr);
    notePids(w);
    assert.ok(await w.until(() => w.status().goal?.status === "done", 60000),
      "the goal finished on the first run: " + JSON.stringify(w.status().goal));
    const g = w.status().goal;
    assert.equal(brainRuns(w), 1, "exactly one brain run — no retry");
    assert.equal(netNotes(w).length, 0, "no network retry was logged: " + JSON.stringify(netNotes(w)));
    const rf = reportText(w, g.id);
    assert.match(rf, /added retry for EAI_AGAIN errors/, "the prose report was stored as the report");
    assert.match(String(g.report || ""), /EAI_AGAIN/, "goal.report kept the prose mention");
    notePids(w);
  } finally {
    try { w.run("stop"); } catch {}
    killAll();
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const settled = await Promise.allSettled([worldRetryThenOk(), worldAlwaysNetFail(), worldProseMention()]);
for (const [i, s] of settled.entries()) {
  if (s.status === "rejected") throw s.reason;
}
console.log("constance-driverloop.netretry: ok");
