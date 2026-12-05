// constance-handouts.instance.test.mjs — the instance wiring in
// constance-handouts.mjs (mintJobId/wtFor/brFor, job 562): with
// CONSTANCE_INSTANCE=B, handOut() mints copy-job ids from the ONE shared
// counter in constance-instances.mjs — seeded by every instance's jobs.json,
// here A's next:50 — and names branches/worktrees with the instance prefix
// (constance-b/job-N, <wts>/b/job-N), never constance/job-N. With
// CONSTANCE_INSTANCE unset the same handOut keeps the old behavior: ids from
// the store's own s.next and constance/job-N names. Each scenario runs in its
// own child process because CONSTANCE_INSTANCE is read at import time. A fake
// /proc reports low memory, so every copy is born "held" — nothing launches.
// Everything lives in mktemp dirs; the temp dirs are removed at the end.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { branchFor, worktreeFor, stateDir as instStateDir } from "./constance-instances.mjs";

// Scratch under /var/tmp (the worktree area), else /run, else the tmp dir.
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-handouts-inst-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const wts = path.join(root, "wts");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const constanceDir = path.join(tabs, "constance"); // the A instance's state dir
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj0, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
process.env.CONSTANCE_WORKTREES = wts;
// A fake /proc: readable but low on memory, so copyRoom() holds every new
// copy instead of launching it (status "held", no process is ever spawned).
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:         1048576 kB\nMemAvailable:    1048576 kB\n");
process.env.CONSTANCE_PROC = proc;

// A real git repo for the project (briefFor/git checks in handOut).
execFileSync("git", ["init", "-q"], { cwd: proj0 });
execFileSync("git", ["-C", proj0, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj0, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj0, "a.txt"), "a\n");
execFileSync("git", ["-C", proj0, "add", "a.txt"]);
execFileSync("git", ["-C", proj0, "commit", "-qm", "init"]);
const proj = fs.realpathSync(proj0);

// Devin judges available (fresh reading, every meter under the red line).
// Practice mode is OFF so handOut builds real copy jobs — the low-memory
// machine is what keeps them held instead of launching.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true,
}));

// A's jobs.json seeded at next:50 (jobs 1..49 implied used): the shared
// counter seeds at 50 for B/C, and an instance-less handOut's s.next is 50.
fs.mkdirSync(constanceDir, { recursive: true });
fs.writeFileSync(path.join(constanceDir, "jobs.json"), JSON.stringify({ goal: null, jobs: [], next: 50 }));

const HANDOUTS_URL = new URL("./constance-handouts.mjs", import.meta.url).href;
const CTX_URL = new URL("./constance-ctx.mjs", import.meta.url).href;
// One child = one instance: sets a running goal on its own store, hands out
// two devin copy jobs (held by the fake low-memory machine) and prints them.
const CHILD = `
import { handOut } from ${JSON.stringify(HANDOUTS_URL)};
import { store } from ${JSON.stringify(CTX_URL)};
store.update((s) => { s.goal = { id: "g1", dir: process.env.PROJ, status: "running", startedAt: Date.now() }; });
const jobs = [];
for (const f of [process.env.F1, process.env.F2]) {
  const r = handOut({ agent: "devin", task: "edit " + f, files: [f] });
  jobs.push({ id: r.job.id, copy: r.job.copy, branch: r.job.branch, worktree: r.job.worktree, status: r.job.status });
}
console.log("JOBS" + JSON.stringify(jobs));
`;

function handOutTwo(extraEnv) {
  const env = { ...process.env, PROJ: proj, F1: "one.txt", F2: "two.txt", ...extraEnv };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], { env, encoding: "utf8" });
  assert.equal(r.status, 0, `child failed (${extraEnv.CONSTANCE_INSTANCE || "unset"}): ${r.stderr}`);
  const line = r.stdout.split("\n").find((l) => l.startsWith("JOBS"));
  assert.ok(line, `child printed no jobs: ${r.stdout} ${r.stderr}`);
  return JSON.parse(line.slice(4));
}

try {
  // ---- B first: its handouts write only to constance-b's jobs.json, so A's
  // seeded next:50 still drives the counter seed when A runs afterwards ----
  const dirB = instStateDir("B", constanceDir);
  assert.equal(dirB, `${constanceDir}-b`);
  const bJobs = handOutTwo({ CONSTANCE_INSTANCE: "B", F1: "b1.txt", F2: "b2.txt" });
  assert.equal(bJobs.length, 2);
  assert.deepEqual(bJobs.map((j) => j.id), [50, 51],
    "B's ids come from the shared counter seeded by A's next:50 — not its own s.next (1)");
  for (const j of bJobs) {
    assert.equal(j.status, "held", "the low-memory machine holds the copy; nothing launches");
    assert.equal(j.branch, branchFor("B", j.id), "branch carries the instance prefix");
    assert.equal(j.branch, `constance-b/job-${j.id}`);
    assert.notEqual(j.branch, branchFor("A", j.id), "never constance/job-N");
    assert.equal(j.worktree, worktreeFor("B", j.id, { CONSTANCE_WORKTREES: wts }), "worktree carries the instance folder");
    assert.equal(j.worktree, path.join(wts, "b", `job-${j.id}`));
    assert.notEqual(j.worktree, worktreeFor("A", j.id, { CONSTANCE_WORKTREES: wts }), "never the flat job-N worktree");
  }
  const bStore = JSON.parse(fs.readFileSync(path.join(dirB, "jobs.json"), "utf8"));
  assert.equal(bStore.jobs.length, 2, "B's jobs landed in its own state dir");
  assert.equal(bStore.next, 1, "B's own counter was never used for ids");

  // ---- unset CONSTANCE_INSTANCE: the old behavior, ids from s.next ----
  const envA = { PROJ: proj, F1: "a1.txt", F2: "a2.txt" };
  const aJobs = handOutTwo(envA);
  assert.equal(aJobs.length, 2);
  assert.deepEqual(aJobs.map((j) => j.id), [50, 51],
    "unset instance: ids follow the store's own s.next (seeded at 50)");
  for (const j of aJobs) {
    assert.equal(j.status, "held");
    assert.equal(j.branch, branchFor("A", j.id), "branch is constance/job-N");
    assert.equal(j.branch, `constance/job-${j.id}`);
    assert.equal(j.worktree, worktreeFor("A", j.id, { CONSTANCE_WORKTREES: wts }), "worktree is the flat job-N path");
    assert.equal(j.worktree, path.join(wts, `job-${j.id}`));
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.instance: tests passed");
