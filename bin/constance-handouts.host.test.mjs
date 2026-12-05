// constance-handouts.host.test.mjs — a project-folder job whose agent+folder
// the owner relaxed to the "host" sandbox level (settings.json
// constanceSandboxLevels, decided by constance-levels.mjs) launches with NO
// bubblewrap: launchJob() (constance-handouts.mjs) rewrites the prompt's done
// file from /tmp/.constance/done-N.json to the job's own tmp and adds
// TMPDIR=<job tmp> to the spawned env, and writes one "host" log line. A
// strict and an extended launch of the same kind of job keep the /tmp done
// file in the prompt and get no job-tmp TMPDIR. The fake `devin` bin (first on
// PATH, ~/.local/bin) appends its argv and TMPDIR to agent-capture.log in its
// working folder — the project dir is writable at every level, so the capture
// proves what the agent was actually told. Runs against mktemp dirs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-host-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home");
const proj = path.join(root, "proj"), tmp = path.join(root, "tmp");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const bin = path.join(home, ".local", "bin");
const capture = path.join(proj, "agent-capture.log");
for (const d of [home, proj, tmp, bin, tabs]) fs.mkdirSync(d, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.TMPDIR = tmp;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
delete process.env.CONSTANCE_INSTANCE; // this test is instance A

execFileSync("git", ["init", "-q"], { cwd: proj });
execFileSync("git", ["-C", proj, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj, "config", "user.name", "t"]);

// The fake agent: record TMPDIR and every argv element into the project
// folder's capture file, then exit. Inside the sandbox the project bind is
// writable and /tmp is the job tmp; on the host it is just the project dir.
fs.writeFileSync(path.join(bin, "devin"), `#!/bin/bash
cap="$(pwd)/agent-capture.log"
{
  echo "PWD=$PWD"
  echo "TMPDIR=\${TMPDIR-<unset>}"
  i=0
  for a in "$@"; do i=$((i+1)); printf 'ARG%d<<%s>>\\n' "$i" "$a"; done
} >>"$cap" 2>/dev/null || true
exit 0
`, { mode: 0o755 });

const writeSettings = (levels) => fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false,
  constanceFirstRunDone: true,
  constanceDevinPlanQuota: true,
  ...(levels ? { constanceSandboxLevels: levels } : {}),
}));

// Practice mode OFF so handOut really launches; devin judges available (fresh
// reading, every meter under the red line, still inside its free window).
writeSettings(null);
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

const readCapture = async () => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try { if (fs.statSync(capture).size > 0) return fs.readFileSync(capture, "utf8"); } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("the fake devin never wrote its capture");
};
const envTmpdir = (cap) => /^TMPDIR=(.*)$/m.exec(cap)?.[1] ?? "";

try {
  const H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");

  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; s.next = 10; });
  const hostEntry = () => ({ agent: "devin", project: proj, level: "host", setAt: Date.now() - 60e3, expiresAt: Date.now() + 36e5 });
  const extEntry = () => ({ agent: "devin", project: proj, level: "extended" });

  const launch = async (levels, tag) => {
    writeSettings(levels);
    fs.writeFileSync(capture, "");
    const r = H.handOut({ agent: "devin", task: `probe ${tag}`, files: [] });
    const job = store.read().jobs.find((j) => j.id === r.job.id);
    assert.equal(job.status, "running", `${tag}: the job launched`);
    const cap = await readCapture();
    return { job, cap };
  };

  // ---- strict: no level entry — the standard sandbox ---------------------
  const strict = await launch(null, "strict");
  assert.equal(strict.job.sandboxLevel, "strict");
  assert.ok(strict.cap.includes(`/tmp/.constance/done-${strict.job.id}.json`), "strict prompt keeps the /tmp done file");
  assert.ok(!strict.cap.includes(`${strict.job.tmp}/.constance/done-${strict.job.id}.json`), "strict prompt has no job-tmp done file");
  assert.notEqual(envTmpdir(strict.cap), strict.job.tmp, "strict launch adds no TMPDIR=<job tmp>");
  assert.equal(envTmpdir(strict.cap), "/tmp", "strict sees only the sandbox's own TMPDIR=/tmp");

  // ---- extended: an extended level entry — still sandboxed ---------------
  const extended = await launch([extEntry()], "extended");
  assert.equal(extended.job.sandboxLevel, "extended");
  assert.ok(extended.cap.includes(`/tmp/.constance/done-${extended.job.id}.json`), "extended prompt keeps the /tmp done file");
  assert.ok(!extended.cap.includes(`${extended.job.tmp}/.constance/done-${extended.job.id}.json`), "extended prompt has no job-tmp done file");
  assert.notEqual(envTmpdir(extended.cap), extended.job.tmp, "extended launch adds no TMPDIR=<job tmp>");
  assert.equal(envTmpdir(extended.cap), "/tmp", "extended sees only the sandbox's own TMPDIR=/tmp");

  // ---- host: the owner relaxed this agent+folder — no sandbox at all -----
  const host = await launch([hostEntry()], "host");
  assert.equal(host.job.sandboxLevel, "host", "the host level was picked for this agent+folder");
  assert.ok(host.cap.includes(`${host.job.tmp}/.constance/done-${host.job.id}.json`), "host prompt points at the job tmp done file");
  assert.ok(!host.cap.includes(`/tmp/.constance/done-${host.job.id}.json`), "host prompt no longer names /tmp");
  assert.equal(envTmpdir(host.cap), host.job.tmp, "host env carries TMPDIR=<job tmp>");

  // Every host run is logged; the two sandboxed ones are not.
  const logs = store.readLog();
  const hostLogs = logs.filter((l) => l.kind === "host");
  assert.equal(hostLogs.length, 1, "exactly one 'host' log line");
  assert.equal(hostLogs[0].job, host.job.id, "the 'host' log line is about the host job");
  assert.equal(store.read().jobs.filter((j) => j.sandboxLevel === "host").length, 1, "only the host job ran on the host");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.host: tests passed");
