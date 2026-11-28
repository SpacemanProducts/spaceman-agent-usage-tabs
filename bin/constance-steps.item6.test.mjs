// constance-steps.mjs nextStep: the plan-while-jobs-run path fed by
// freeSlots/readyTasks/planning (job 501's shouldPlan() inputs). With jobs in
// flight a free session slot, a ready queue under READY_MAX, an open checklist
// item and no planning step already running means a plan step, not a wait —
// and a plan that moved nothing still counts toward the nudge cap.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "constance-steps-item6-"));
process.env.HOME = path.join(scratch, "home");
process.env.XDG_STATE_HOME = path.join(scratch, "state");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });

const { nextStep, MAX_NUDGES, REVIEW_BATCH } = await import("./constance-steps.mjs");

const item = (n, state = "todo") => ({ n, text: `item ${n}`, state, jobs: [] });
const now = 1_000_000_000;
const inflight = [{ id: 7, status: "running" }, { id: 8, status: "waiting" }];
const base = {
  openItems: [item(1)], inFlight: inflight, stepsDone: 1, now,
  reviewable: [], batch: REVIEW_BATCH,
};

// Jobs in flight, a free slot, few ready tasks, an open item: plan, not wait.
assert.deepEqual(nextStep({ ...base, freeSlots: 2, readyTasks: 3, planning: false }), { action: "plan" });
assert.deepEqual(nextStep({ ...base, freeSlots: 1, readyTasks: 0, planning: false }), { action: "plan" });
// The arguments also take lists/maps, like shouldPlan() itself.
assert.deepEqual(nextStep({ ...base, freeSlots: [1], readyTasks: [{ id: 1 }], planning: [] }), { action: "plan" });
// A free slot alone isn't enough: the ready queue at READY_MAX waits.
assert.deepEqual(nextStep({ ...base, freeSlots: 5, readyTasks: 15, planning: false }), { action: "wait", why: "2 jobs in flight" });
assert.deepEqual(nextStep({ ...base, freeSlots: 5, readyTasks: 40, planning: false }), { action: "wait", why: "2 jobs in flight" });
// No free slot: wait.
assert.deepEqual(nextStep({ ...base, freeSlots: 0, readyTasks: 0, planning: false }), { action: "wait", why: "2 jobs in flight" });
// No open item: wait (nothing to plan for).
assert.deepEqual(nextStep({ ...base, openItems: [], freeSlots: 5, readyTasks: 0, planning: false }), { action: "wait", why: "2 jobs in flight" });
// A planning step already running: wait, even with a free slot and open items.
assert.deepEqual(nextStep({ ...base, freeSlots: 5, readyTasks: 0, planning: true }), { action: "wait", why: "2 jobs in flight" });
assert.deepEqual(nextStep({ ...base, freeSlots: 5, readyTasks: 0, planning: [{ id: 9 }] }), { action: "wait", why: "2 jobs in flight" });
// Omitted args default to no planning (the old behavior).
assert.equal(nextStep({ ...base }).action, "wait");

// A plan step that moved nothing while a worker is still going waits for it,
// however many nudges are spent: the goal never ends with a job out.
assert.equal(MAX_NUDGES, 3);
const still = { ...base, freeSlots: 1, readyTasks: 0, planning: false, lastMark: "1/0/0/0", mark: "1/0/0/0" };
for (let n = 0; n <= MAX_NUDGES; n++)
  assert.deepEqual(nextStep({ ...still, nudges: n }), { action: "wait", why: "2 jobs in flight" }, `a running job, ${n} nudges: wait`);
// With only queued or held jobs left she is nudged, up to MAX_NUDGES, then waits.
const queued = [{ id: 8, status: "waiting" }, { id: 9, status: "held" }];
for (let n = 0; n < MAX_NUDGES; n++)
  assert.deepEqual(nextStep({ ...still, inFlight: queued, nudges: n }), { action: "plan", nudge: true });
assert.deepEqual(nextStep({ ...still, inFlight: queued, nudges: MAX_NUDGES }), { action: "wait", why: "2 jobs in flight" });
// A review that reviewed nothing at the cap waits while jobs are out, and ends the goal only when none are.
const done = [{ id: 1, finishedAt: 1 }];
assert.equal(nextStep({ ...still, reviewable: done, nudges: MAX_NUDGES }).action, "wait");
assert.deepEqual(nextStep({ ...still, inFlight: [], reviewable: done, nudges: MAX_NUDGES }), { action: "done", why: "no progress after the nudges" });
// A wait is never a nudge, even at the cap.
assert.deepEqual(
  nextStep({ ...base, freeSlots: 0, readyTasks: 0, planning: false, nudges: MAX_NUDGES, lastMark: "1/0/0/0", mark: "1/0/0/0" }),
  { action: "wait", why: "2 jobs in flight" },
);
// Progress between steps resets the stall: no nudge flag.
assert.deepEqual(
  nextStep({ ...base, freeSlots: 1, readyTasks: 0, planning: false, nudges: 2, lastMark: "1/0/0/0", mark: "1/1/0/0" }),
  { action: "plan" },
);

fs.rmSync(scratch, { recursive: true, force: true });
console.log("constance-steps.item6: all assertions passed");
