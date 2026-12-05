// constance-handouts.repoclaim.test.mjs — the repo-claim gate in launchJob()
// (job 653's wiring): a project-folder job (no worktree of its own) claims its
// repo for this instance before it launches, so two Constance instances never
// run non-copy jobs in the same repo at once. Here instance A (CONSTANCE_INSTANCE
// unset) hands out against a fake sibling instance B whose state dir exists and
// whose claimRepo() claim on the repo is LIVE (its pid is this test process, so
// pidAlive passes):
//   - a non-copy handout into that repo is refused — handOut throws, the job is
//     born "stopped" with a "not launched" summary, no log file, nothing spawns;
//   - with the claim released the same handout proceeds and the claim file now
//     names instance A;
//   - a copy job (own worktree) shares the project's repo, so since job 811 it
//     is refused while ANOTHER live instance holds the claim, launches when
//     this instance holds it, and launches over a dead holder's stale claim.
// Everything lives in mktemp dirs with a fake HOME/XDG_STATE_HOME under
// /var/tmp; a fake /proc reports a calm machine so the copy isn't held, and a
// fake `devin` in the fake home's .local/bin (read-only bound into every
// sandbox) exits at once, so real launches leave nothing running.
// Run: node bin/constance-handouts.repoclaim.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

// Scratch under /var/tmp (the worktree area), else /run, else the tmp dir.
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-repoclaim-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const wts = path.join(root, "wts"), tmp = path.join(root, "tmp");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(proj0, { recursive: true }); fs.mkdirSync(wts, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
// The fake agent lives in the fake home's .local/bin — HOME_RO binds it
// read-only into every worker sandbox, so `devin` resolves inside the box.
const bin = path.join(home, ".local", "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "devin"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.TMPDIR = tmp;
process.env.CONSTANCE_WORKTREES = wts;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
// A fake /proc: a calm machine with plenty of free memory, so copyRoom()
// never holds a copy — the copy job below really launches.
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");
process.env.CONSTANCE_PROC = proc;
// bwrap mounts a tmpfs at /run/user/<uid>; make the mountpoint exist (same as
// constance-donefile.test.mjs) so the sandbox can be built.
try { fs.mkdirSync(`/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}`, { recursive: true }); } catch {}

// A real git repo: repoKey()/claimRepo() need `git rev-parse` to answer, and
// the copy job's worktree is a real `git worktree add`.
execFileSync("git", ["init", "-q"], { cwd: proj0 });
execFileSync("git", ["-C", proj0, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj0, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj0, "a.txt"), "a\n");
execFileSync("git", ["-C", proj0, "add", "a.txt"]);
execFileSync("git", ["-C", proj0, "commit", "-qm", "init"]);
const proj = fs.realpathSync(proj0);

// Devin judges available (fresh reading, every meter under the red line,
// plan-quota opt-in on and live model list present). Practice mode OFF so
// handOut really launches.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true,
}));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

let store = null;
try {
  const H = await import("./constance-handouts.mjs");
  store = (await import("./constance-ctx.mjs")).store;
  const I = await import("./constance-instances.mjs");
  const J = await import("./constance-jobs.mjs");

  const claimInstance = () => {
    const dir = path.join(I.sharedDir(J.stateDir()), "repos");
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
    assert.equal(files.length, 1, "exactly one repo claim file");
    return JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8")).instance;
  };

  const shared = I.sharedDir(J.stateDir());
  const dirB = I.stateDir("B", J.stateDir()); // <store.dir>-b: the sibling's state dir
  assert.equal(dirB, `${store.dir}-b`);
  // The sibling instance exists on disk — only then does launchJob take the
  // pool lock and check repo claims at all.
  fs.mkdirSync(dirB, { recursive: true });

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 10;
  });

  // ---- B holds a LIVE claim on the repo (pid = this process: alive) ------
  const claimB = I.claimRepo("B", proj, shared);
  assert.equal(claimInstance(), "B", "the sibling's claim is on disk");

  // A non-copy handout into the claimed repo is refused before anything
  // launches: handOut throws, the job is stopped, no log file was ever made.
  assert.throws(
    () => H.handOut({ agent: "devin", task: "read-only look", files: [] }),
    /repo is claimed by instance B/);
  {
    const jobs = store.read().jobs;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, "stopped");
    assert.match(jobs[0].summary, /not launched: repo is claimed by instance B/);
    assert.equal(jobs[0].pid, undefined, "nothing was spawned");
    assert.equal(fs.existsSync(path.join(store.dir, `job-${jobs[0].id}.log`)), false,
      "the launch never reached the log-file step");
    assert.equal(claimInstance(), "B", "the refused job did not steal the claim");
  }

  // ---- the claim is gone: the same handout proceeds and records A's ------
  claimB.release();
  const r = H.handOut({ agent: "devin", task: "read-only look", files: [] });
  const job = store.read().jobs.find((j) => j.id === r.job.id);
  assert.equal(job.status, "running", "the non-copy job launched once the repo was free");
  assert.equal(job.worktree, undefined, "a non-copy job has no worktree — it runs in the repo itself");
  assert.equal(claimInstance(), "A", "launchJob recorded this instance's claim on the repo");

  // ---- copy jobs and the repo claim (job 811): a copy works in its own
  // worktree but still shares the project's repo, so launchJob() refuses it
  // while another LIVE instance holds the claim. B re-claims first. --------
  I.releaseRepo("A", proj, shared);
  const claimB2 = I.claimRepo("B", proj, shared);
  assert.equal(claimInstance(), "B");

  // (a) refused while B holds the claim live: handOut throws, the job is
  // born stopped naming the holder, and no worktree is ever created.
  assert.throws(
    () => H.handOut({ agent: "devin", task: "edit a copy file", files: ["copy-a.txt"] }),
    /repo is claimed by instance B/);
  {
    const j = store.read().jobs.find((x) => (x.files || []).includes("copy-a.txt"));
    assert.ok(j, "the refused copy job is on record");
    assert.equal(j.status, "stopped");
    assert.match(j.summary, /not launched: repo is claimed by instance B/);
    assert.ok(j.worktree, "the refused copy still names its would-be worktree");
    assert.equal(fs.existsSync(j.worktree), false, "the refusal happened before the worktree step");
    assert.equal(claimInstance(), "B", "the refused copy did not steal the claim");
  }
  claimB2.release();

  // (b) this instance holds the claim itself: the copy launches — the goal's
  // own claim is never a reason to refuse its own copies.
  const claimA = I.claimRepo("A", proj, shared);
  assert.equal(claimInstance(), "A");
  const c = H.handOut({ agent: "devin", task: "edit a copy file", files: ["copy-b.txt"] });
  const cjob = store.read().jobs.find((j) => j.id === c.job.id);
  assert.equal(cjob.status, "running", "the copy job launched while this instance held the repo claim");
  assert.equal(cjob.copy, 1);
  assert.ok(cjob.worktree && cjob.worktree.startsWith(wts), "the copy works in its own worktree");
  assert.equal(claimInstance(), "A", "a copy job never touches the repo claim");
  claimA.release();

  // (c) a dead holder's claim is stale: repoHolder reports nothing live, so
  // the copy launches over it. The claim's recorded pid is a real pid that
  // has already exited (spawnSync reaps it before returning).
  const deadPid = spawnSync("true").pid;
  assert.ok(deadPid > 0, "got a pid for the dead holder");
  const claimDead = I.claimRepo("B", proj, shared, { pid: deadPid });
  assert.equal(claimInstance(), "B", "the dead holder's claim file is on disk");
  const d = H.handOut({ agent: "devin", task: "edit a copy file", files: ["copy-c.txt"] });
  const djob = store.read().jobs.find((j) => j.id === d.job.id);
  assert.equal(djob.status, "running", "the copy job launched over a dead holder's claim");
  assert.ok(djob.copy > 0, "the dead-holder copy is a real numbered copy");
  assert.ok(djob.worktree && djob.worktree.startsWith(wts), "the copy works in its own worktree");
  claimDead.release();
} finally {
  // Detached job children (bwrap/sh/fake agent) and `git worktree remove` can
  // still hold files under root for a moment after the run: wait for every
  // recorded job pid to exit, then remove with retries.
  try {
    const pids = (store ? store.read().jobs : []).map((j) => j.pid).filter((p) => Number.isInteger(p) && p > 0);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const alive = pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
      if (!alive.length) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch {}
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log("constance-handouts.repoclaim: tests passed");
