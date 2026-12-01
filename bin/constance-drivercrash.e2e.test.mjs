// End to end in a scratch HOME with XDG_STATE_HOME unset (her state lives under
// ~/.local/state), fake claude/grok/busctl/notify-send on PATH: the driver is
// killed mid-goal. The watcher — the driver's supervisor — records each death
// in driver-crashes.jsonl, respawns her while the restart budget lasts (her
// running brain session and job are adopted, never relaunched), and after the
// third death inside the window stops her: driverHalted, no fourth spawn —
// until the owner's Keep going starts her again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
// Same scratch-root pattern as the other e2e tests: /var/tmp first (a world
// rooted under /tmp is invisible inside a worker's sandbox).
let root = "";
for (const base of ["/var/tmp", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-drvcrash-e2e-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-drvcrash-e2e-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
const home = path.join(root, "home"), bin = path.join(root, "bin"), repo = path.join(root, "repo");
assert.ok(path.isAbsolute(bin), "fake bin dir must be absolute before it goes on PATH");
// XDG_STATE_HOME is deliberately NOT set for the children: stateDir() falls
// back to $HOME/.local/state, so the whole world lives under the fake home.
const tabs = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
const storeDir = path.join(tabs, "constance");
fs.mkdirSync(storeDir, { recursive: true }); fs.mkdirSync(path.join(home, "Projects"), { recursive: true });
fs.mkdirSync(bin); fs.mkdirSync(repo);
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");

// data.json fresh (the collector never runs), one available worker (grok) and
// Claude's own limits low. settings: real run, no use-it-or-lose-it spare goals.
const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] },
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1, resetsAt: soon(24) }] },
]}));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceUseItOrLoseIt: false }));

// Fake grok: a job that never finishes — it just stays alive, so the goal is
// mid-flight the whole test.
fs.writeFileSync(path.join(bin, "grok"), `#!/bin/bash
sleep 300
`, { mode: 0o755 });

// Fake Constance (the claude CLI): one planning run that delegates a job, then
// hangs so her brain session is still alive when the driver dies (the respawned
// driver must adopt it, not start a second session). Each run appends a line.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
echo run >> "${root}/claude-runs.log"
$C delegate --agent grok --files crash.txt --task "add crash.txt for the crash goal" >> "${root}/brain.out" 2>&1
sleep 300
`, { mode: 0o755 });

// A fake busctl that stays quiet (the watcher lives as long as the goal does),
// and a fake notify-send so a needs-you never pops a real notification.
fs.writeFileSync(path.join(bin, "busctl"), "#!/bin/bash\nsleep 600\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "notify-send"), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${root}/notified.txt"\n`, { mode: 0o755 });
// A fake /proc so the copy ramp sees a calm machine (same trick as constance-testkit).
const proc = path.join(root, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

const env = { ...process.env, HOME: home, SQUAD_PROJECTS: path.join(home, "Projects"),
  PATH: `${bin}:${process.env.PATH}`, CONSTANCE_PROC: proc, CONSTANCE_RAMP_GAP_MS: "0",
  CONSTANCE_WAIT_TICK_MS: "300",
  CONSTANCE_WATCH_TICK_MS: "200", CONSTANCE_DRIVER_DEAD_MS: "400", CONSTANCE_NO_NOTIFY: "1" };
delete env.XDG_STATE_HOME;
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, step = 200) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(step); } return false; };
const state = () => { try { return JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")); } catch { return { goal: null, jobs: [] }; } };
const goal = () => state().goal;
const crashes = () => { try { return fs.readFileSync(path.join(storeDir, "driver-crashes.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const logLines = () => { try { return fs.readFileSync(path.join(storeDir, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const claudeRuns = () => { try { return fs.readFileSync(path.join(root, "claude-runs.log"), "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Any leftover from THIS run carries the fake HOME in its environ — a real
// session's Constance can never match.
const sweep = (sig = "SIGKILL") => {
  let pids = [];
  try { pids = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)); } catch { return; }
  for (const d of pids) {
    try {
      if (!fs.readFileSync(`/proc/${d}/environ`, "utf8").includes(`HOME=${home}`)) continue;
      process.kill(Number(d), sig);
    } catch {}
  }
};

try {
  assert.equal(run("start", "--dir", repo, "--goal", "1. crash goal: add crash.txt via a worker").status, 0);
  assert.ok(await until(() => state().jobs.some((j) => j.status === "running")), "the delegated job is running: " + JSON.stringify(state().jobs));
  const job = state().jobs.find((j) => j.status === "running");
  assert.ok(job, "a job is in flight");
  assert.equal(claudeRuns().length, 1, "one brain session so far");

  // ---- Kill 1: a crash line lands and a new driver picks the goal up. Her
  // brain session and the running job are adopted — nothing is relaunched.
  const killAndWait = async (n) => {
    const before = goal();
    assert.ok(before?.driverPid > 0, "a driver pid is recorded");
    process.kill(-before.driverPid, "SIGKILL");
    assert.ok(await until(() => crashes().length >= n && goal()?.driverPid && goal().driverPid !== before.driverPid && alive(goal().driverPid)),
      `crash ${n} recorded and a new driver up: ` + JSON.stringify({ crashes: crashes(), goal: goal() }));
    return before.driverPid;
  };

  const dead1 = await killAndWait(1);
  {
    const c = crashes(), g = goal();
    assert.equal(c.length, 1);
    assert.equal(c[0].pid, dead1, "the crash names the dead driver");
    assert.equal(c[0].code, null, "SIGKILL leaves no exit code");
    assert.ok(!g.driverHalted, "under the cap she is not halted");
    assert.equal(state().jobs.filter((j) => j.goal === g.id).length, 1, "still exactly one job — none relaunched");
    assert.equal(state().jobs.find((j) => j.id === job.id)?.pid, job.pid, "the same job process still runs");
    assert.equal(claudeRuns().length, 1, "her brain session was adopted, not restarted");
  }

  // ---- Kill 2: same again — second crash, second respawn.
  const dead2 = await killAndWait(2);
  assert.equal(crashes().length, 2);
  assert.equal(crashes()[1].pid, dead2);
  assert.equal(state().jobs.filter((j) => j.goal === goal().id).length, 1, "still one job");
  assert.equal(claudeRuns().length, 1, "still one brain session");

  // ---- Kill 3: the restart budget (3 in 10 min) is spent — no fourth spawn,
  // driverHalted set, a needs-you note logged.
  const dead3 = await (async () => {
    const before = goal();
    process.kill(-before.driverPid, "SIGKILL");
    assert.ok(await until(() => crashes().length >= 3 && goal()?.driverHalted === true),
      "the third crash halts her: " + JSON.stringify({ crashes: crashes(), goal: goal() }));
    return before.driverPid;
  })();
  {
    assert.equal(crashes().length, 3);
    assert.equal(crashes()[2].pid, dead3);
    const g = goal();
    assert.equal(g.driverHalted, true, "driverHalted is set");
    assert.equal(g.driverPid, dead3, "no new driver was spawned");
    assert.ok(!alive(dead3), "the third driver is really gone");
    await sleep(1500);
    assert.equal(goal().driverPid, dead3, "still no spawn a moment later");
    assert.equal(crashes().length, 3, "no more crashes recorded while halted");
    assert.ok(logLines().some((l) => l.kind === "needs-you" && /crash/i.test(l.text)), "a needs-you note explains the halt: " + JSON.stringify(logLines().filter((l) => l.kind === "needs-you")));
  }

  // ---- Keep going is the owner's "start her again": it clears the halt and
  // the watcher spawns a fresh driver (the crash count stays at 3).
  fs.writeFileSync(path.join(storeDir, "keep-going.json"), JSON.stringify({ title: "Session", resetsAt: Date.now() + 4 * 3600e3, at: Date.now() }));
  assert.ok(await until(() => goal()?.driverHalted === undefined && goal()?.driverPid && goal().driverPid !== dead3 && alive(goal().driverPid)),
    "Keep going cleared the halt and a new driver is up: " + JSON.stringify(goal()));
  assert.equal(crashes().length, 3, "the revive recorded no new crash");
  assert.equal(state().jobs.filter((j) => j.goal === goal().id).length, 1, "the job is still the same single one");
  assert.equal(claudeRuns().length, 1, "her brain session was still adopted");
} finally {
  try { run("stop"); } catch {}
  await sleep(300);
  sweep("SIGTERM");
  await sleep(200);
  sweep("SIGKILL");
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
console.log("constance-drivercrash.e2e: ok");
