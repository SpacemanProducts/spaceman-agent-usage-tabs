// constance-driverloop.pool.test.mjs — the shared-pool gate inside decideStep
// (constance-driverloop.mjs poolPlanGate): with sibling instance state dirs
// (A/B/C under the same constance state root) only the instance
// pool.nextInstance() picks may get a "plan" step, and only while
// pool.planningAllowed() says its letter may still plan on the shared Session
// meter; every other instance gets a "wait" step instead. With no live
// sibling the gate is off and decideStep is exactly the old step decision.
//
// One process plays all three instances: CONSTANCE_INSTANCE is what
// instId() reads per call, while store.dir stays instance A's dir — so A's
// queue.json also carries B's and C's pending tasks (the self row's ready
// count always comes from store.dir, whatever letter is being played).
// Fake HOME/XDG_STATE_HOME under mktemp; nothing real is launched or read.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-dloop-pool-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(tabs, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CONSTANCE_RAMP_GAP_MS = "0";

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { nextInstance, planningAllowed } = await import("./constance-pool.mjs");
const { runningSessions } = await import("./constance-slots.mjs");
const { INSTANCES } = await import("./constance-instances.mjs");

// A's state dir is the store's; B and C are its -b/-c siblings (the same
// layout constance-instances.stateDir produces).
const dirA = store.dir, dirB = `${dirA}-b`, dirC = `${dirA}-c`;
assert.equal(dirA, path.join(tabs, "constance"));
const DIRS = { A: dirA, B: dirB, C: dirC };
const proj = { A: path.join(root, "proj-a"), B: path.join(root, "proj-b"), C: path.join(root, "proj-c") };
for (const p of Object.values(proj)) fs.mkdirSync(p);

const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };

// The shared Session meter every instance reads (data.json at the tabs dir).
// sessionPct is a fraction here; decideStep works in percent.
const writeMeter = (sessionPct) => writeJson(path.join(tabs, "data.json"), {
  generatedAt: Date.now(),
  agents: [{ id: "claude", name: "Claude", installed: true, signedIn: true, limits: [
    { title: "Session", percent: sessionPct, resetsAt: new Date(Date.now() + 2 * 3600e3).toISOString() },
    { title: "Weekly", percent: 0.2, resetsAt: new Date(Date.now() + 6 * 86400e3).toISOString() },
  ] }],
});

const goal = (id, dir, status = "running") => ({ id, status, dir, text: "Ship it.\n1. first\n2. second" });
const job = (id, goalId, files, status = "running") => ({ id, goal: goalId, agent: "devin", status, files });
const taskFor = (i, file, goalId) => ({ id: i + 1, task: `queued ${file}`, files: [file], agent: "", status: "pending", createdAt: Date.now(), goal: goalId });

// The fake world: each instance's goal, its jobs (what decideStep's `s`
// carries when this process plays that letter) and its ready queue — one
// pending task per instance unless a scenario says otherwise. Job files and
// queue files never overlap, so nothing is ever blocked as busy.
const world = {
  A: { goal: goal("gA", proj.A), jobs: [], ready: ["a-queue.txt"] },
  B: { goal: goal("gB", proj.B), jobs: [job(21, "gB", ["b-job.txt"])], ready: ["b-queue.txt"] },
  C: { goal: goal("gC", proj.C), jobs: [], ready: ["c-queue.txt"] },
};

const applyWorld = () => {
  const allProjects = {};
  for (const id of INSTANCES) {
    const X = world[id], tasks = X.ready.map((f, i) => taskFor(i, f, X.goal.id));
    writeJson(path.join(DIRS[id], "jobs.json"), { goal: X.goal, jobs: X.jobs, next: 100 });
    writeJson(path.join(DIRS[id], "queue.json"), { next: 100, projects: { [proj[id]]: tasks } });
    allProjects[proj[id]] = tasks;
  }
  writeJson(path.join(dirA, "queue.json"), { next: 100, projects: allProjects });
};

// decideStep as instance `id`: the env letter is read per call; the state `s`
// is that instance's own goal/jobs.
const decide = (id) => {
  process.env.CONSTANCE_INSTANCE = id;
  try { return dl.decideStep({ goal: world[id].goal, jobs: world[id].jobs }); }
  finally { delete process.env.CONSTANCE_INSTANCE; }
};

// The copies rows poolPlanGate builds, from the caller's seat: the caller's
// own row counts its pending queue and session jobs; a sibling row counts
// ready work only while its goal runs (a paused goal shares the meter and its
// running sessions but reports no ready work) and sessions only while live.
const copiesFor = (selfId) => INSTANCES.map((id) => {
  const X = world[id];
  if (id === selfId) return { instance: id, ready: X.ready.length, running: runningSessions(X.jobs, "devin") };
  const live = X.goal && (X.goal.status === "running" || X.goal.status === "paused");
  return { instance: id,
    ready: live && X.goal.status === "running" ? X.ready.length : 0,
    running: live ? runningSessions(X.jobs, "devin") : 0 };
});

// Instance `id` plans iff the pool lets it: its letter may still plan AND it
// is the instance nextInstance() hands the next free slot.
const shouldPlan = (id, pct) => planningAllowed(id, pct) && nextInstance(copiesFor(id)) === id;

const checkWorld = (sessionPct, label) => {
  writeMeter(sessionPct); applyWorld();
  const pct = sessionPct * 100, out = {};
  for (const id of INSTANCES) {
    const step = decide(id);
    out[id] = step;
    const want = shouldPlan(id, pct) ? "plan" : "wait";
    assert.equal(step.action, want,
      `${label}: instance ${id} should ${want} (got ${step.action}${step.why ? ` — ${step.why}` : ""})`);
    if (step.action === "wait")
      assert.match(step.why, /pool slot|Session limit|usage pause/, `${label}: ${id}'s wait names the pool gate`);
  }
  return out;
};

try {
  // ---- no sibling dirs: the gate is off, decideStep is the old decision --
  assert.equal(fs.existsSync(dirB), false, "no B state dir yet");
  assert.equal(fs.existsSync(dirC), false, "no C state dir yet");
  assert.equal(dl.decideStep({ goal: goal("gSolo", proj.A), jobs: [] }).action, "plan");
  // Jobs in flight with no project dir keep the old wait rule.
  assert.equal(dl.decideStep({ goal: { id: "gSolo2", status: "running", text: "1. a" },
    jobs: [job(1, "gSolo2", ["x-job.txt"])] }).action, "wait");
  assert.equal(fs.existsSync(dirB), false, "decideStep never creates sibling dirs");
  assert.equal(fs.existsSync(dirC), false, "decideStep never creates sibling dirs");

  // ---- sibling dirs present but no live goal: still a lone instance -----
  world.B.goal = goal("gB", proj.B, "done");
  world.C.goal = goal("gC", proj.C, "done");
  applyWorld();
  assert.equal(dl.decideStep({ goal: world.A.goal, jobs: world.A.jobs }).action, "plan",
    "idle siblings don't arm the pool gate");
  world.B.goal = goal("gB", proj.B);
  world.C.goal = goal("gC", proj.C);

  // ---- W1: A and C have no running sessions, B has one -> A wins the tie -
  const w1 = checkWorld(0.5, "W1");
  assert.equal(nextInstance(copiesFor("A")), "A", "W1: nextInstance picks A");
  assert.equal(w1.A.action, "plan");
  assert.equal(w1.B.action, "wait");
  assert.equal(w1.C.action, "wait");

  // ---- W2: A runs 2, C runs 1, B runs 0 -> B wins the slot ----------------
  world.A.jobs = [job(11, "gA", ["a-job1.txt"]), job(12, "gA", ["a-job2.txt"])];
  world.B.jobs = [];
  world.C.jobs = [job(31, "gC", ["c-job.txt"])];
  const w2 = checkWorld(0.5, "W2");
  assert.equal(nextInstance(copiesFor("B")), "B", "W2: nextInstance picks B");
  assert.equal(w2.A.action, "wait");
  assert.equal(w2.B.action, "plan");
  assert.equal(w2.C.action, "wait");

  // ---- W3: only B has ready work -> B is the only one that can plan ------
  world.A.ready = []; world.C.ready = [];
  world.A.jobs = []; world.B.jobs = []; world.C.jobs = [];
  const w3 = checkWorld(0.5, "W3");
  assert.equal(nextInstance(copiesFor("B")), "B", "W3: nextInstance picks B");
  assert.equal(w3.A.action, "wait");
  assert.equal(w3.B.action, "plan");
  assert.equal(w3.C.action, "wait");

  // ---- W4: the shared Session meter reaches the planning stop lines ------
  // 85%: B (stop 75) and C (stop 80) may not plan even though B holds the
  // slot; A (stop 90) may plan but the slot is B's, so everyone waits.
  const w4a = checkWorld(0.85, "W4-85");
  assert.match(w4a.B.why, /Session limit is at 85%/, "B stopped by the shared Session limit");
  assert.match(w4a.B.why, /stops planning at 75%/, "B's line is 75%");
  assert.match(w4a.C.why, /stops planning at 80%/, "C's line is 80%");
  assert.match(w4a.A.why, /pool slot/, "A waits on B's slot, not the meter");
  // 70%: everyone is under their line; B plans again.
  checkWorld(0.7, "W4-70");
  // 95%: even A's 90% line is past — nobody plans.
  const w4c = checkWorld(0.95, "W4-95");
  for (const id of INSTANCES) assert.equal(w4c[id].action, "wait", `W4-95: ${id} waits at 95%`);

  // ---- W5: a paused sibling shares the meter but has no ready work ------
  // B paused with a running session and queued tasks: it still counts as
  // live (shared meter) and its session still counts, but its ready row is 0
  // for the others — A is the only instance nextInstance() can pick.
  world.A.ready = ["a-queue.txt"]; world.C.ready = [];
  world.A.jobs = []; world.C.jobs = [];
  world.B.jobs = [job(21, "gB", ["b-job.txt"])];
  world.B.goal = goal("gB", proj.B, "paused");
  world.C.goal = goal("gC", proj.C);
  const w5 = checkWorld(0.5, "W5");
  assert.equal(w5.A.action, "plan", "W5: A plans — the paused sibling can't win the slot");
  assert.equal(w5.B.action, "wait");
  assert.equal(w5.C.action, "wait");
} finally {
  delete process.env.CONSTANCE_INSTANCE;
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-driverloop.pool.test.mjs: ok");
