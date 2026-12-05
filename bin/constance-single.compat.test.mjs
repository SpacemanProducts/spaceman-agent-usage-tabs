// constance-single.compat.test.mjs — the pre-instance layout: only the base
// Constance state dir exists (no constance-b/constance-c siblings, no shared
// pool dir). fillSlots() must still hand out a lone instance's full copy
// allowance — pinned to 10 via constanceMaxCopies since CAPS.devin.copies is
// now 20 — as copy numbers 1..10, constance/job-N branches, every job
// born held on the low-memory fake /proc, and no sibling or pool-lock path
// created. Run: node bin/constance-single.compat.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-single-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const cdir = path.join(tabs, "constance");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj0, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_INSTANCE = "A";
process.env.CONSTANCE_WORKTREES = path.join(root, "wts");
process.env.CONSTANCE_RAMP_GAP_MS = "0";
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

// Devin judges available on a fresh reading; practice mode is OFF so handOut
// builds real copy jobs — the low-memory machine is what keeps them held.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));
// constanceMaxCopies pins Devin's copy limit to 10 so the expectations below
// stay fixed even though CAPS.devin.copies is 20.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false, constanceMaxCopies: 10, constanceFirstRunDone: true, constanceDevinPlanQuota: true,
}));

try {
  const H = await import("./constance-handouts.mjs");
  const { store, copySlots, limitOf } = await import("./constance-ctx.mjs");
  const { addTask, pendingTasks } = await import("./constance-queue.mjs");
  const { INSTANCES, stateDir: instStateDir, sharedDir } = await import("./constance-instances.mjs");
  const { POOL_FILE } = await import("./constance-pool.mjs");

  assert.equal(store.dir, cdir, "the store is the base Constance state dir");
  assert.equal(limitOf("devin"), 10, "Devin's lone-instance copy limit is 10");

  const siblingDirs = INSTANCES.map((id) => instStateDir(id, cdir));
  const shared = sharedDir(cdir);
  const noPoolArtifacts = () => {
    for (const d of siblingDirs.slice(1)) assert.equal(fs.existsSync(d), false, `${path.basename(d)} was not created`);
    assert.equal(fs.existsSync(shared), false, "the instances' shared dir was not created");
    assert.equal(fs.existsSync(path.join(shared, `${POOL_FILE}.lock`)), false, "no pool lock exists");
    assert.equal(fs.existsSync(path.join(shared, POOL_FILE)), false, "no pool file exists");
  };
  noPoolArtifacts();

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 1;
  });
  for (let i = 1; i <= 11; i++) addTask(proj, { task: `devin task ${i}`, files: [`dt${i}.txt`], agent: "devin", goal: "g1" }, store.dir);

  const s0 = store.read();
  assert.equal(copySlots(s0, "devin", proj).length, 0, "no Devin copy slots before the sweep");
  assert.equal(H.copySlotsEverywhere(s0, "devin", proj).length, 0, "no slots are visible to sibling instances either");

  H.fillSlots();

  const s1 = store.read();
  const handed = s1.jobs.filter((j) => j.agent === "devin" && j.copy);
  assert.equal(handed.length, 10, "fillSlots hands out exactly Devin's 10-copy limit");
  assert.deepEqual(handed.map((j) => j.copy).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "copy numbers are 1..10");
  for (const j of handed) {
    assert.equal(j.status, "held", `job ${j.id} is held on the low-memory machine`);
    assert.match(j.heldReason || "", j.id === 1 ? /low memory/ : /low memory|earlier copies are still held/,
      `job ${j.id} names why it is held`);
    assert.equal(j.branch, `constance/job-${j.id}`, `job ${j.id} keeps the lone-instance branch name`);
    assert.equal(j.worker, `Devin ${j.copy}`, `job ${j.id} is numbered by its copy`);
  }
  assert.equal(new Set(handed.map((j) => j.branch)).size, 10, "all ten branch names are distinct");

  const slots = copySlots(s1, "devin", proj);
  assert.equal(slots.length, 10, "copySlots counts all ten held copies");
  assert.deepEqual(H.copySlotsEverywhere(s1, "devin", proj).map((j) => j.id), slots.map((j) => j.id),
    "with no sibling dirs, copySlotsEverywhere is exactly copySlots");

  const still = pendingTasks(proj, store.dir, "g1");
  assert.equal(still.length, 1, "the 11th Devin task stays queued at the cap");
  assert.equal(still[0].task, "devin task 11");

  noPoolArtifacts();
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-single.compat: tests passed");
