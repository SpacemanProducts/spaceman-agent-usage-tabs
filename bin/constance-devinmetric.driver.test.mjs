// Constance Devin metric on the real driver loop: a real goal (fake claude
// brain that stays alive) in a temp repo and temp state dir, driven only
// through real `node bin/constance.mjs` processes with fake `claude`/`devin`
// on PATH — the same shape as e2e-ten-copies.test.mjs.
//
//   - settings.json turns practice mode off; four `delegate --agent devin`
//     calls each get a copy that really runs (the fake devin sleeps so the
//     copies are still working while the driver heartbeats).
//   - the driver's heartbeat (sampleCopiesRunning, once a minute) must append
//     records to metric.jsonl in the state dir.
//   - then three surfaces must show a numeric Devin metric, not
//     "not available": the status/board overview (`status` -> overview.metric),
//     the end report (`report`) and the productivity report (`prodreport`).
//
// Every file lives under one mkdtemp dir; the children get HOME and the XDG
// vars pointed inside it, so nothing touches the real home or state folders.
// The scratch root must sit outside /tmp: sandboxed jobs get a fresh /tmp and
// could not see the fake agents there (same rule as e2e-plugin-writes).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { metricFile, readSamples } from "./constance-devinmetric.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const underTmp = (p) => { const r = path.resolve(p); return r === "/tmp" || r.startsWith("/tmp/"); };
let root = "";
for (const base of ["/var/tmp", path.join(os.homedir(), ".cache"), path.join(os.homedir(), ".local", "share"), os.tmpdir()]) {
  if (!path.isAbsolute(base) || underTmp(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-devinmetric-driver-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-driver-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
if (underTmp(root)) {
  console.log("skip: no writable scratch folder outside /tmp");
  process.exit(0);
}

const bin = path.join(root, "bin"), fakeHome = path.join(root, "home"), state = path.join(root, "state");
assert.ok(path.isAbsolute(bin), "fake bin dir must be absolute before it goes on PATH");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");
const repo = path.join(root, "repo"), worktrees = path.join(root, "worktrees"), proc = path.join(root, "proc");
for (const d of [bin, fakeHome, state, repo, worktrees, proc]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(fakeHome, "Projects"), { recursive: true });
fs.mkdirSync(path.join(fakeHome, ".config"), { recursive: true });
fs.mkdirSync(path.join(fakeHome, ".cache"), { recursive: true });

const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");
// The project's real test command: a self-merge runs it sandboxed.
fs.mkdirSync(path.join(repo, ".constance")); fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "test: true\n");
git("add", ".constance/rules.md"); git("commit", "-qm", "project rules");

// Fake devin: same shape as e2e-ten-copies — the done file path and the file it
// edits both come out of the prompt, it passes the pwd check in its own
// worktree, commits the one file it was given and reports its tests passed.
// The sleep keeps the copies "running" long enough for a heartbeat sample to
// see them working, not just finished.
fs.writeFileSync(path.join(bin, "devin"), `#!/bin/bash
p="\${@: -1}"; f=$(grep -o '/[^ ]*/.constance/done-[0-9]*.json' <<<"$p" | head -1)
[[ -n "$f" ]] || exit 0   # not a job prompt (the collector runs e.g. "grok models"): never touch the cwd
want=$(grep -o 'if it is not exactly [^ ]*, stop now' <<<"$p" | head -1 | sed 's/^if it is not exactly //; s/, stop now$//')
here=$(pwd)
[[ -n "$want" && "$here" == "$want" ]] || { echo "pwd check failed: here=$here want=$want"; exit 1; }
[[ "$f" == "/tmp/.constance/"* ]] || { echo "done file $f is not in the sandbox tmp"; exit 1; }
name=$(sed -n 's/^Only edit these files: \\([^ ,]*\\)\\..*/\\1/p' <<<"$p" | head -1); name=\${name:-x.txt}
sleep 20
before=$(git rev-parse HEAD)
echo "devin $name" > "$name"; git add "$name"; git commit -qm "devin: $name" || true
after=$(git rev-parse HEAD); c=""; [[ "$after" != "$before" ]] && c="$after"
echo "{\\"summary\\": \\"added \${name%.*}, tests passed\\", \\"commit\\": \\"$c\\", \\"files\\": [\\"$name\\"], \\"tests\\": \\"passed\\"}" > "$f"
`, { mode: 0o755 });

// Fake Constance: the goal stays running while the test drives `delegate`
// itself; it leaves a plain report line in report-<goal>.txt (the driver's
// report file is the brain's stdout) and then sleeps so the goal never ends.
fs.writeFileSync(path.join(bin, "claude"), "#!/bin/bash\necho 'Constance report: delegated the Devin copies; their tests passed.'\nsleep 600\n", { mode: 0o755 });
// A quiet fake bus and notify-send: nothing she does may reach the real session
// bus or pop a real notification.
fs.writeFileSync(path.join(bin, "busctl"), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "notify-send"), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${root}/notified.txt"\n`, { mode: 0o755 });

// Her state: claude far under her own limit, devin available; settings turn
// practice mode off.
const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] },
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] }] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceMaxCopies: 10, constanceUseItOrLoseIt: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

// Calm fake /proc for the copy ramp: plenty of memory, so all four start.
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_CONFIG_HOME: path.join(root, "config"), XDG_CACHE_HOME: path.join(root, "cache"),
  XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), SQUAD_PROJECTS: path.join(fakeHome, "Projects"), PATH: `${bin}:${process.env.PATH}`,
  CONSTANCE_WORKTREES: worktrees, CONSTANCE_PROC: proc, CONSTANCE_RAMP_GAP_MS: "0", CONSTANCE_TOKENS_GAP_MS: "500",
  CONSTANCE_WAIT_TICK_MS: "1000", CONSTANCE_NO_NOTIFY: "1" };
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8", timeout: 120000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jobsFile = path.join(storeDir, "jobs.json");
const allJobs = () => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs;

// A "numeric Devin metric" in a surface's text: a percent or a count sitting on
// a filled/avg-running/slots/devin phrase (or the reverse order).
const METRIC_RE = /(filled|avg running|slots?|devin)[^\n]{0,60}\d|\d[^\n]{0,60}(filled|running|slots?|devin)/i;
const metricFailures = [];

try {
  assert.equal(run("start", "--dir", repo, "--goal", "1. have Devin add f1.txt through f4.txt").status, 0, "the goal starts");

  // Four copy jobs, one distinct file each: they really launch and run.
  for (let i = 1; i <= 4; i++) {
    const r = run("delegate", "--agent", "devin", "--files", `f${i}.txt`, "--task", `add f${i} and report tests passed`);
    assert.equal(r.status, 0, `delegate ${i} failed: ${r.stderr}`);
  }
  assert.ok(allJobs().filter((j) => j.agent === "devin" && j.copy).length >= 1, "no Devin copy job was created");

  // The driver's heartbeat samples once a minute (SAMPLE_GAP_MS). `jobs` is the
  // sweep that notices done files; polling it also keeps freshData() honest.
  // Two samples are needed before today() can weigh a span, so wait for them.
  const mf = metricFile(storeDir);
  const deadline = Date.now() + 140000;
  let recs = [];
  for (;;) {
    run("jobs");
    try { recs = readSamples(storeDir); } catch {}
    if (recs.length >= 2 || Date.now() > deadline) break;
    await sleep(1000);
  }

  // metric.jsonl exists in the state dir with at least one sample, written by
  // the real driver's sampleCopiesRunning().
  assert.ok(fs.existsSync(mf), `metric.jsonl missing at ${mf}`);
  assert.ok(recs.length >= 1, `metric.jsonl has no samples (${mf})`);

  // Surface 1: the status/board overview — overview.metric is today's filled %.
  {
    const r = run("status");
    assert.equal(r.status, 0, `status failed: ${r.stderr}`);
    const p = JSON.parse(r.stdout);
    const m = p?.overview?.metric;
    if (!Number.isFinite(m)) metricFailures.push(`status overview.metric is ${JSON.stringify(m)} ("not available"), not a number`);
  }

  // Surface 2: the end report (`C report`) — the goal's report text.
  {
    const r = run("report");
    assert.equal(r.status, 0, `report failed: ${r.stderr}`);
    const p = JSON.parse(r.stdout);
    const text = String(p?.report || "");
    if (!METRIC_RE.test(text)) metricFailures.push(`report shows no numeric Devin metric (report=${JSON.stringify(text.slice(0, 160))})`);
  }

  // Surface 3: the productivity report (`C prodreport`) — its Copy slots block
  // prints filled %, avg running and idle slot-minutes.
  {
    const r = run("prodreport");
    assert.equal(r.status, 0, `prodreport failed: ${r.stderr}`);
    const text = r.stdout;
    const block = text.split("\n").filter((l) => /filled:|avg running:|idle:/.test(l)).join(" | ");
    if (/filled: not available|avg running: not available|idle: not available/.test(block) || !METRIC_RE.test(block))
      metricFailures.push(`prodreport Copy slots block has no numeric Devin metric (${block || "block missing"})`);
  }

  assert.deepEqual(metricFailures, [], `Devin metric missing on real surfaces:\n${metricFailures.join("\n")}`);
} finally {
  try { run("stop"); } catch {}
  await sleep(500);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
console.log("constance-devinmetric.driver.test.mjs: ok");
