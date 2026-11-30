// constance-steps.planwhile.test.mjs — job 584: the driverloop gate that lets
// a planning step start while jobs are still running. decideStep()
// (bin/constance-driverloop.mjs, the nextStep call near line 155) hands
// nextStep() freeSlots = Devin's copy limit minus this project's held copy
// slots, readyTasks = the goal's ready queue, and planning = a live brain
// step; shouldPlan() (constance-slots.mjs) then plans while a session slot is
// free, the ready queue is under READY_MAX (15), an item is open and no
// planning step already runs.
//
// Job 1400 / job 1373: while jobs are in flight AND the ready queue still has
// tasks, nextStep() no longer plans — the queued tasks already fill the free
// slots. The exception is an open checklist item no job is tagged to at all
// (jobs empty): that one still gets a plan step. With an empty ready queue it
// plans exactly as before.
//
// Driven here with fake state on a mktemp XDG_STATE_HOME: 8 running Devin
// copies (free slots left of the 20-copy cap), 5 ready tasks and one open
// checklist item whose
// jobs are all in flight must WAIT; the same with an item that has no job at
// all must plan; an empty ready queue plans as before. The ready queue at 15,
// or all copies running, still waits. decideStep() is pure over its
// { goal, jobs } argument — no agent or claude is launched.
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

// Copy jobs hold a Devin copy slot while running; Devin's copy cap is 20
// (CAPS in constance-ramp.mjs). `items` is the job's --item tag (untagged = none).
const copyJob = (n, g, d, items) => ({ id: 100 + n, goal: g.id, agent: "devin", dir: d, copy: n, status: "running", files: [`w${n}.txt`], ...(items ? { items } : {}) });
const copies = (n, g, d, items) => Array.from({ length: n }, (_, i) => copyJob(i + 1, g, d, items));
const queue = (g, d, n, tag) => {
  for (let i = 0; i < n; i++) addTask(d, { task: `ready ${tag} ${i + 1}`, files: [`q${tag}${i + 1}.txt`], goal: g.id }, store.dir);
};

try {
  // One open checklist item ("1. wire it up"), no jobs ticked.
  const proj = path.join(root, "proj"); fs.mkdirSync(proj);
  const goal = { id: "gP", status: "running", dir: proj, text: "Ship the feature.\n1. wire it up" };

  // 8 running Devin copies leave free slots; 5 ready tasks are under
  // READY_MAX. The item's only jobs are the running copies, so the queued
  // tasks already fill the free slots: wait, don't pile on a plan step.
  queue(goal, proj, 5, "a");
  assert.equal(dl.decideStep({ goal, jobs: copies(8, goal, proj) }).action, "wait",
    "8 running copies + 5 ready tasks + every item has a job waits");

  // One task short of the cap still waits (14 < READY_MAX but the queue feeds).
  queue(goal, proj, 9, "b");
  assert.equal(dl.decideStep({ goal, jobs: copies(8, goal, proj) }).action, "wait",
    "14 ready tasks under READY_MAX still waits while every item has a job");

  // The ready queue at READY_MAX (15) fills the room: wait, even with free slots.
  queue(goal, proj, 1, "c");
  assert.equal(dl.decideStep({ goal, jobs: copies(8, goal, proj) }).action, "wait",
    "15 ready tasks hits READY_MAX: wait");

  // An open item no job is tagged to still plans while tasks are queued: its
  // copies all cover item 1, item 2 has no job at all. 5 ready tasks, 8
  // running copies with free slots left.
  const projR = path.join(root, "projR"); fs.mkdirSync(projR);
  const goalR = { id: "gR", status: "running", dir: projR, text: "Ship it.\n1. wire it up\n2. write the docs" };
  queue(goalR, projR, 5, "e");
  assert.equal(dl.decideStep({ goal: goalR, jobs: copies(8, goalR, projR, "1") }).action, "plan",
    "5 ready tasks but item 2 has no job: plan");

  // With an empty ready queue the gate is as before: free slots + an open item
  // plan while jobs run.
  const projS = path.join(root, "projS"); fs.mkdirSync(projS);
  const goalS = { id: "gS", status: "running", dir: projS, text: "Ship it.\n1. wire it up" };
  assert.equal(dl.decideStep({ goal: goalS, jobs: copies(8, goalS, projS) }).action, "plan",
    "8 running copies + empty ready queue + 1 open item plans while jobs run");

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
