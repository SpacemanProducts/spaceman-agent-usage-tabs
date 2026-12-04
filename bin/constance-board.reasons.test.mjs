// bin/constance-board.reasons.test.mjs — the Now line's pause states carry a
// plain reason AND one next step. nowStep() names what the owner does next
// for a goal paused for her limits, a needs-owner stop, a queue stopped for
// the owner and a queue the owner paused; pauseNote()'s agent-pause sentence
// ends with how the pause lifts. Running and free goals carry no step.
// Scratch dirs via makeScratchDir — never the plugin folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import { nowLine, nowStep, pauseNote } from "./constance-board.mjs";
import { pauseAgent } from "./constance-pauses.mjs";
import { makeScratchDir } from "./scratch-root.mjs";

const dir = makeScratchDir("constance-board-reasons-");
assert.ok(dir, "scratch dir");
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const MIN = 60e3;

try {
  const pausedGoal = { id: "g", status: "paused", pauseReason: "Session at 91%" };
  const stoppedGoal = { id: "g", status: "stopped", needsOwner: "Job 3 hit a merge conflict." };
  const runningGoal = { id: "g", status: "running" };
  const queued = [{ id: "q1" }, { id: "q2" }];

  // ---- paused goal: the reason line is unchanged, the step says it retries.
  assert.equal(nowLine({ goal: pausedGoal }), "Paused for her limits: Session at 91%.");
  const pStep = nowStep({ goal: pausedGoal });
  assert.ok(pStep.length > 0, "a paused goal carries a next step");
  assert.match(pStep, /retr/i, "the paused-goal step says it retries by itself");
  assert.equal(nowStep({ goal: { id: "g", status: "paused" } }).length > 0, true, "no pauseReason still steps");

  // ---- needs-owner stop: answer it, then start the next goal (or a new one).
  assert.equal(nowLine({ goal: stoppedGoal, goalQueue: queued }), "She stopped: Job 3 hit a merge conflict. The queue waits for you.");
  assert.equal(nowStep({ goal: stoppedGoal, goalQueue: queued }), "Answer it, then press Start next.");
  assert.equal(nowStep({ goal: stoppedGoal }), "Answer it, then give her a new goal.");

  // ---- queue held by the owner ("Resume queue" is the real chip).
  assert.equal(nowLine({ goalQueue: queued, queueHeld: true }), "Queue paused: 2 goals wait for Resume queue.");
  assert.equal(nowStep({ goalQueue: queued, queueHeld: true }), "Press Resume queue when you're ready.");

  // ---- queue stopped for the owner ("Start next" clears the stop).
  assert.equal(nowLine({ goalQueue: queued, queuePaused: "job 3 hit a merge conflict" }), "The goal queue is paused: job 3 hit a merge conflict");
  assert.equal(nowStep({ goalQueue: queued, queuePaused: "job 3 hit a merge conflict" }), "Press Start next to move on.");

  // ---- agent pause: pauseNote's sentence now says how it ends.
  pauseAgent(dir, "devin", { reason: "Upgrade to Pro", until: NOW + 30 * MIN, now: NOW });
  const note = pauseNote(dir, NOW);
  assert.match(note, /Devin paused: said Upgrade to Pro; tries again at \d{2}:\d{2}\./);
  assert.match(note, /It ends by itself then\.$/, "the agent-pause line carries its next step");
  assert.equal(pauseNote(dir, NOW + 40 * MIN), "", "an expired pause is still silence — no step either");

  // ---- running and free goals carry no step.
  assert.equal(nowStep({ goal: runningGoal, jobs: [] }), "", "a running goal has no pause step");
  assert.equal(nowStep({ goal: runningGoal, goalQueue: queued, queueHeld: true }), "", "a running goal's paused queue adds no step");
  assert.equal(nowStep({}), "", "no goal is free — no step");
  assert.equal(nowStep({ goal: { id: "g", status: "done" } }), "", "a finished goal has no step");
  assert.equal(nowStep({ goal: { id: "g", status: "stopped" } }), "", "a plain stop without needsOwner has no step");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("constance-board.reasons: ok");
