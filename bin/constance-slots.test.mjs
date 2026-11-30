// Constance's session slots: only running/waiting jobs hold an agent session
// (held jobs have files reserved but no session yet; finished, in-review,
// settling and self-merging jobs are done running), files stay locked until
// the job lands or is rejected, freeSlots is max minus live sessions, and
// shouldPlan fires while slots and items remain even with jobs in flight.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-slots-home-"));

const { holdsSession, runningSessions, freeSlots, lockedFiles, shouldPlan, READY_MAX } =
  await import("./constance-slots.mjs");

const job = (id, status, over = {}) => ({ id, agent: "devin", status, files: [`f${id}.mjs`], items: [1], ...over });

// --- holdsSession / runningSessions -------------------------------------
for (const status of ["running", "waiting", "starting", "held-starting"])
  assert.equal(holdsSession(job(1, status)), true, `${status} holds a session`);
for (const status of ["held", "finished", "merged", "accepted", "sent back", "stopped", "conflict", "failed"])
  assert.equal(holdsSession(job(1, status)), false, `${status} holds no session`);
assert.equal(holdsSession(job(1, "held", { starting: true })), true, "a held job mid-launch counts");
assert.equal(holdsSession(job(1, "finished", { selfMerging: true })), false, "self-merging is done running");
assert.equal(holdsSession(null), false);

const mixed = [
  job(1, "running"), job(2, "waiting"), job(3, "held"), job(4, "finished"),
  job(5, "merged"), job(6, "accepted"), job(7, "sent back"), job(8, "stopped"),
  job(9, "conflict"), job(10, "failed"), job(11, "running", { agent: "grok" }),
  job(12, "finished", { settling: Date.now() }), job(13, "finished", { selfMerging: true }),
];
assert.equal(runningSessions(mixed, "devin"), 2, "only running + waiting count, per agent");
assert.equal(runningSessions(mixed, "grok"), 1);
assert.equal(runningSessions(mixed), 3, "no agent counts every session in the list");
assert.equal(runningSessions(mixed, "codex"), 0);

// --- freeSlots ------------------------------------------------------------
assert.equal(freeSlots(mixed, 10, "devin"), 8);
assert.equal(freeSlots([job(1, "running"), job(2, "running"), job(3, "running")], 2, "devin"), 0, "never negative");
assert.equal(freeSlots([], 10), 10, "default max is 10");
assert.equal(freeSlots([job(1, "held")], 10, "devin"), 10, "held jobs don't eat sessions");

// --- lockedFiles ----------------------------------------------------------
const lockers = [
  job(1, "running", { files: ["a.mjs"] }),
  job(2, "waiting", { files: ["b.mjs"] }),
  job(3, "held", { files: ["c.mjs"] }),
  job(4, "finished", { files: ["d.mjs"] }),
  job(5, "finished", { files: ["e.mjs"], settling: Date.now() }),
  job(6, "finished", { files: ["f.mjs"], selfMerging: true }),
  job(7, "merged", { files: ["g.mjs"] }),
  job(8, "accepted", { files: ["h.mjs"] }),
  job(9, "sent back", { files: ["i.mjs"] }),
  job(10, "stopped", { files: ["j.mjs"] }),
  job(11, "conflict", { files: ["k.mjs"] }),
  job(12, "failed", { files: ["l.mjs"] }),
  job(13, "running", { files: ["a.mjs", "", null] }),
];
assert.deepEqual([...lockedFiles(lockers)].sort(), ["a.mjs", "b.mjs", "c.mjs", "d.mjs", "e.mjs", "f.mjs"],
  "open jobs lock files; landed or rejected jobs free them");
assert.equal(lockedFiles([]).size, 0);
assert.equal(lockedFiles([job(1, "finished", { settling: Date.now() - 120000 })]).size, 1,
  "an expired settling marker is ignored but the finished status still locks");

// --- shouldPlan -----------------------------------------------------------
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: 1, planning: false }), true);
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: [{ n: 1 }], planning: false }), true,
  "openItems takes a list too");
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: [{ id: 1 }], openItems: 2, planning: [] }), true,
  "readyTasks/planning take lists too");
assert.equal(shouldPlan({ freeSlots: 0, readyTasks: 0, openItems: 1, planning: false }), false, "no free slot");
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: READY_MAX, openItems: 1, planning: false }), false,
  "the queue is full enough");
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: READY_MAX - 1, openItems: 1, planning: false }), true);
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: 0, planning: false }), false, "nothing open");
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: [], planning: false }), false);
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: 1, planning: true }), false,
  "a planning step already runs");
assert.equal(shouldPlan({ freeSlots: 1, readyTasks: 0, openItems: 1, planning: [{}] }), false);
assert.equal(shouldPlan(), false, "empty args plan nothing");

// The point of the change: planning no longer waits for an empty board.
const busyBoard = [job(1, "running"), job(2, "running"), job(3, "finished")];
assert.equal(shouldPlan({
  freeSlots: freeSlots(busyBoard, 10, "devin"),
  readyTasks: 3,
  openItems: { 1: 3 },
  planning: false,
}), true, "plans while jobs are in flight");

console.log("constance-slots: all assertions passed");
