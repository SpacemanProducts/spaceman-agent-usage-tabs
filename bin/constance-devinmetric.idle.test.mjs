// constance-devinmetric idle causes end to end: synthetic snapshots go through
// sample() (which attributes the dominant idle cause) and then summarize()
// (which time-weights the records). Asserts each cause — planning, review
// (finished jobs waiting), clash (file clashes), empty (dry queue), ending,
// memory and limits — lands in idleMinutes the way docs/devin-metric.md
// describes, that limit-paused and inactive spans count for nothing, and that
// gaps over 2 minutes are capped at MAX_GAP_MS.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Scratch lives under /var/tmp (falling back to the OS temp dir); HOME and
// XDG_STATE_HOME are faked and everything is removed on exit.
const scratch = (() => {
  try { return fs.mkdtempSync(path.join("/var/tmp", "constance-devinmetric-idle-")); }
  catch { return fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-idle-")); }
})();
process.env.HOME = scratch;
process.env.XDG_STATE_HOME = path.join(scratch, "state");
fs.mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));

const { CAUSES, MAX_GAP_MS, sample, summarize } = await import("./constance-devinmetric.mjs");

const T0 = 1_800_000_000_000;
const MIN = 60e3;

// One minute of state0 followed by one (unweighted) sample of state1.
const span = (state0, state1 = { t: T0 + MIN, active: true, running: 10, ready: 0, inReview: 0, max: 10, cause: null }) =>
  summarize([sample({ ...state0, t: T0 }), sample(state1)]);

const devin = (status, extra = {}) => ({ agent: "devin", status, ...extra });
const runningJob = () => devin("running");

// ------------------------------------------------------------ each cause

// planning: a live goal with nothing running, queued, finished or held —
// Constance is thinking, not stalled. 4 empty slots x 1 min.
let s = span({ goal: { status: "running" }, max: 4, jobs: [] });
assert.equal(s.activeMinutes, 1);
assert.equal(s.idleMinutes.planning, 4);
assert.equal(s.idleMinutes.empty, 0);
assert.equal(s.idleMinutes.memory, 0);

// review: finished jobs awaiting review claim empty slots (they hold files,
// not a running agent). inReview 3 of max 5 -> filled 3, empty 2, all review.
s = span({ goal: { status: "running" }, max: 5,
  jobs: [devin("finished"), devin("finished"), devin("finished")] });
assert.equal(s.idleMinutes.review, 2);
assert.equal(s.idleMinutes.empty, 0);
assert.equal(s.idleMinutes.planning, 0);

// clash: held jobs whose reason is a file overlap claim slots first; clash
// wins the dominant cause and takes all 3 empty slots with it.
s = span({ goal: { status: "running" }, max: 4,
  jobs: [runningJob(),
    devin("held", { heldReason: "files overlap with job 7" }),
    devin("held", { heldReason: "files overlap with job 9" })] });
assert.equal(s.idleMinutes.clash, 3);
assert.equal(s.idleMinutes.empty, 0);

// Queue entries flagged clash/blocked also feed the clash cause.
s = span({ goal: { status: "running" }, max: 3,
  jobs: [runningJob()],
  queue: [{ status: "blocked", clash: true }, { status: "held", blocked: "clash" }] });
assert.equal(s.idleMinutes.clash, 2);
assert.equal(s.idleMinutes.empty, 0);

// empty: work in flight but a dry queue — nothing explains the idle slots.
s = span({ goal: { status: "running" }, max: 4, jobs: [runningJob()] });
assert.equal(s.idleMinutes.empty, 3);
assert.equal(s.idleMinutes.planning, 0);

// ending: the goal is winding down, so leftover idle is expected.
s = span({ goal: { status: "running" }, max: 4, ending: true, jobs: [runningJob()] });
assert.equal(s.idleMinutes.ending, 3);
assert.equal(s.idleMinutes.empty, 0);

// memory: held jobs whose reason matches neither clash nor limits default to
// memory. 2 memory holds of 3 empty -> memory wins the leftover.
s = span({ goal: { status: "running" }, max: 4,
  jobs: [runningJob(),
    devin("held", { heldReason: "low memory: 900 MiB free" }),
    devin("held", { heldReason: "low memory: 1.0 GiB free" })] });
assert.equal(s.idleMinutes.memory, 3);
assert.equal(s.idleMinutes.empty, 0);

// limits: held jobs at a copy/agent cap claim slots as limits (a span that is
// itself limit-paused is skipped entirely — covered below).
s = span({ goal: { status: "running" }, max: 4,
  jobs: [runningJob(),
    devin("held", { heldReason: "agent at its copy cap" }),
    devin("held", { heldReason: "devin not available until reset" })] });
assert.equal(s.idleMinutes.limits, 3);
assert.equal(s.idleMinutes.empty, 0);

// ------------------------------------------------------------ exclusions

// Limit-paused spans count for nothing: the paused sample's own "limits"
// cause is never weighted, and only the active minute before it counts.
s = summarize([
  sample({ t: T0, goal: { status: "running" }, max: 4, jobs: [runningJob()] }),
  sample({ t: T0 + MIN, limitPaused: true, max: 4, running: 0, ready: 0, inReview: 0 }),
  sample({ t: T0 + 2 * MIN, goal: { status: "running" }, max: 4, jobs: [runningJob()] }),
]);
assert.equal(s.activeMinutes, 1);
assert.equal(s.idleMinutes.empty, 3, "the active sample's idle still counts");
assert.equal(s.idleMinutes.limits, 0, "the limit-paused span is left out");

// A window that is entirely limit-paused has nothing to measure.
s = summarize([
  sample({ t: T0, limitPaused: true, max: 4, running: 0, ready: 0, inReview: 0 }),
  sample({ t: T0 + MIN, limitPaused: true, max: 4, running: 0, ready: 0, inReview: 0 }),
]);
assert.equal(s.note, "not available");
assert.equal(s.activeMinutes, null);

// Inactive spans count for nothing either.
s = summarize([
  sample({ t: T0, active: false, max: 4, running: 0, ready: 0, inReview: 0, cause: "empty" }),
  sample({ t: T0 + MIN, active: true, running: 10, ready: 0, inReview: 0, max: 4, cause: null }),
]);
assert.equal(s.note, "not available", "the only weighted span was inactive");

// ------------------------------------------------------------ gap cap

// A 10-minute hole between samples weighs at most MAX_GAP_MS (2 minutes):
// activeMinutes and the idle slot-minutes are both capped, not 10 minutes.
s = summarize([
  sample({ t: T0, goal: { status: "running" }, max: 4, jobs: [runningJob()] }), // cause "empty", 3 idle
  sample({ t: T0 + 10 * MIN, goal: { status: "running" }, max: 4, jobs: [runningJob()] }),
]);
assert.equal(MAX_GAP_MS, 120000);
assert.equal(s.activeMinutes, 2);
assert.equal(s.idleMinutes.empty, 6, "3 idle slots x the capped 2 minutes");

// A gap under the cap weighs its real length.
s = summarize([
  sample({ t: T0, goal: { status: "running" }, max: 4, jobs: [runningJob()] }),
  sample({ t: T0 + 90e3, goal: { status: "running" }, max: 4, jobs: [runningJob()] }),
]);
assert.equal(s.activeMinutes, 1.5);
assert.equal(s.idleMinutes.empty, 4.5);

// ------------------------------------------------------------ sanity

assert.deepEqual(CAUSES, ["planning", "review", "clash", "empty", "ending", "memory", "limits"]);
console.log("constance-devinmetric.idle.test.mjs: ok");
