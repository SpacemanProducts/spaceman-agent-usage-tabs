// constance-handouts.pool.test.mjs — the shared Devin pool across Constance
// instances (job 535's wiring, copySlotsEverywhere/siblingStateDirs/
// poolLockNeeded in constance-handouts.mjs): with sibling instance state dirs
// on disk, the base instance's fillSlots()/handOut() count every instance's
// running/held devin copies on the same repo, so 4 (B) + 3 (C) sibling copies
// leave only 3 of the 10 Devin slots free — fillSlots hands out exactly 3 and
// a further handOut is refused at the cap, never an 11th copy. With no
// sibling dirs the same instance still gets all 10. A fake /proc reports low
// memory, so every copy is born "held" — nothing real ever launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-pool-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj0, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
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

// Devin judges available (fresh reading, every meter under the red line).
// Practice mode is OFF so handOut builds real copy jobs — the low-memory
// machine is what keeps them held instead of launching. Plan-quota opt-in
// and live model list are on so Devin stays available after the free window
// ended.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceMaxCopies: 10, constanceDevinPlanQuota: true }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

// A sibling instance's jobs.json: only its `jobs` array is read (read-only),
// and a job counts toward the shared pool under the same rule copySlots uses —
// same agent, same repo dir, a copy number, and a live session or 'held'.
const writeJobs = (dir, jobs, next = 1) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs.json"), JSON.stringify({ goal: null, jobs, next }));
};
const sibJob = (id, copy, tag, file) => ({
  id, goal: "gsib", agent: "devin", repo: proj, dir: proj,
  files: [file], task: `sibling ${tag} ${id}`, copy, worker: `Devin ${copy}`,
  worktree: path.join(root, `sib-wt-${tag}-${id}`), branch: `sib-${tag}-${id}`,
  status: "running", createdAt: Date.now() - 3600e3, startedAt: Date.now() - 3500e3,
});

try {
  const H = await import("./constance-handouts.mjs");
  const { store, limitOf } = await import("./constance-ctx.mjs");
  const { addTask, pendingTasks, removeTask } = await import("./constance-queue.mjs");
  const { stateDir: instStateDir } = await import("./constance-instances.mjs");

  const base = store.dir;                       // the A instance's state dir
  const dirB = instStateDir("B", base);         // <base>-b
  const dirC = instStateDir("C", base);         // <base>-c
  assert.notEqual(dirB, base);
  assert.notEqual(dirC, base);

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 100;
  });
  const devinJobs = () => store.read().jobs.filter((j) => j.agent === "devin" && j.copy);
  const sibJobs = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8")).jobs;

  // ---- lone instance: no sibling dirs, all 10 slots are its own ----------
  assert.equal(fs.existsSync(dirB), false, "no B state dir yet");
  assert.equal(fs.existsSync(dirC), false, "no C state dir yet");
  for (let i = 1; i <= 12; i++) addTask(proj, { task: `lone devin ${i}`, files: [`lone${i}.txt`], agent: "devin", goal: "g1" }, store.dir);
  H.fillSlots();
  let jobs = devinJobs();
  assert.equal(jobs.length, 10, "a lone instance hands out all 10 Devin copies");
  assert.ok(jobs.every((j) => j.status === "held"), "the low-memory machine holds them; nothing launches");
  assert.equal(H.copySlotsEverywhere(store.read(), "devin", proj).length, 10, "copySlotsEverywhere sees all 10");
  assert.equal(pendingTasks(proj, store.dir, "g1").length, 2, "the 11th and 12th tasks stay queued");
  assert.throws(() => H.handOut({ agent: "devin", task: "one too many", files: ["extra.txt"] }),
    /already has 10 copies/, "an 11th copy is refused at the cap");

  // Reset for the shared-pool phase: drop this instance's jobs and the two
  // leftover queued tasks.
  for (const t of pendingTasks(proj, store.dir, "g1")) removeTask(proj, t.id, store.dir);
  store.update((s) => { s.jobs = []; });

  // ---- shared pool: B runs 4 devin copies (1-4), C runs 3 (5-7) ----------
  writeJobs(dirB, [1, 2, 3, 4].map((i) => sibJob(i, i, "b", `b${i}.txt`)));
  writeJobs(dirC, [5, 6, 7].map((i) => sibJob(i, i, "c", `c${i}.txt`)));

  const s0 = store.read();
  assert.equal(H.copySlotsEverywhere(s0, "devin", proj).length, 7,
    "the base instance counts the siblings' 7 running copies on the same repo");
  assert.equal(limitOf("devin") - H.copySlotsEverywhere(s0, "devin", proj).length, 3,
    "that leaves only 3 free Devin slots in the shared pool");

  for (let i = 1; i <= 5; i++) addTask(proj, { task: `pool devin ${i}`, files: [`p${i}.txt`], agent: "devin", goal: "g1" }, store.dir);
  H.fillSlots();

  jobs = devinJobs();
  assert.equal(jobs.length, 3, "fillSlots hands out only the 3 free shared-pool slots");
  assert.ok(jobs.every((j) => j.status === "held"), "every copy is held; nothing launches");
  assert.deepEqual(jobs.map((j) => j.copy).sort((a, b) => a - b), [8, 9, 10],
    "the new copies take the pool's remaining numbers 8-10");
  assert.equal(pendingTasks(proj, store.dir, "g1").length, 2, "tasks 4 and 5 stay queued: the pool is full");

  const total = jobs.length + sibJobs(dirB).length + sibJobs(dirC).length;
  assert.equal(total, 10, "10 devin copies across A+B+C — never an 11th");
  assert.throws(() => H.handOut({ agent: "devin", task: "one too many", files: ["extra.txt"] }),
    /already has 10 copies/, "handOut refuses past the shared cap");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.pool: tests passed");
