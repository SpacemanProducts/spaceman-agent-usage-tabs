// constance-steps.planwhile.test.mjs — job 584: the driverloop gate that lets
// a planning step start while jobs are still running. decideStep()
// (bin/constance-driverloop.mjs, the nextStep call near line 155) hands
// nextStep() freeSlots = Devin's copy limit minus this project's held copy
// slots, readyTasks = the goal's ready queue, and planning = a live brain
// step; shouldPlan() (constance-slots.mjs) then plans while a session slot is
// free, the ready queue is under READY_MAX (15), an item is open and no
// planning step already runs.
//
// Driven here with fake state on a mktemp XDG_STATE_HOME: 8 running Devin
// copies (2 of 10 slots free), 5 ready tasks and one open checklist item
// must choose "plan"; the ready queue at 15, or all 10 copies running, must
// not. decideStep() is pure over its { goal, jobs } argument — no agent or
// claude is launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Scratch root under /var/tmp (per the job brief), /tmp as fallback. Set
// HOME/XDG_STATE_HOME before importing: constance-ctx.mjs fixes its store
// dir and PATH at import time.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-planwhile-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const home = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");

// A fresh data.json keeps freshData() from ever spawning the collector.
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { addTask } = await import("./constance-queue.mjs");

// One open checklist item ("1. wire it up"), no jobs ticked. Copy jobs hold a
// Devin copy slot while running; Devin's published copy cap is 10.
const proj = path.join(root, "proj"); fs.mkdirSync(proj);
const goal = { id: "gP", status: "running", dir: proj, text: "Ship the feature.\n1. wire it up" };
const copyJob = (n, g = goal, d = proj) => ({ id: 100 + n, goal: g.id, agent: "devin", dir: d, copy: n, status: "running", files: [`w${n}.txt`] });
const copies = (n, g = goal, d = proj) => Array.from({ length: n }, (_, i) => copyJob(i + 1, g, d));
const queue = (g, d, n, tag) => {
  for (let i = 0; i < n; i++) addTask(d, { task: `ready ${tag} ${i + 1}`, files: [`q${tag}${i + 1}.txt`], goal: g.id }, store.dir);
};

try {
  // 8 running Devin copies leave 2 free slots; 5 ready tasks are under
  // READY_MAX; one open item: the gate opens and the step is a plan.
  queue(goal, proj, 5, "a");
  assert.equal(dl.decideStep({ goal, jobs: copies(8) }).action, "plan",
    "8 running copies + 5 ready tasks + 1 open item plans while jobs run");

  // One task short of the cap still plans (14 < READY_MAX).
  queue(goal, proj, 9, "b");
  assert.equal(dl.decideStep({ goal, jobs: copies(8) }).action, "plan",
    "14 ready tasks is still under READY_MAX: plan");

  // The ready queue at READY_MAX (15) fills the room: wait, even with free slots.
  queue(goal, proj, 1, "c");
  assert.equal(dl.decideStep({ goal, jobs: copies(8) }).action, "wait",
    "15 ready tasks hits READY_MAX: wait");

  // All twenty Devin copies running: no free session slot, so wait even with a
  // short queue. A second project keeps this scenario's queue at 5.
  const proj2 = path.join(root, "proj2"); fs.mkdirSync(proj2);
  const goal2 = { id: "gQ", status: "running", dir: proj2, text: "Other work.\n1. do it" };
  queue(goal2, proj2, 5, "d");
  assert.equal(dl.decideStep({ goal: goal2, jobs: copies(20, goal2, proj2) }).action, "wait",
    "20 running copies hold every Devin slot: wait");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-steps.planwhile: all assertions passed");
