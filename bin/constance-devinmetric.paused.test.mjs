// constance-devinmetric paused/other-goal samples: the filledPct headline
// (filled slot-minutes over active slot-minutes — the share of active time
// ALL slots were filled) is "not available" with no samples, 100% while all
// ten Devin slots stay busy, 50% when half the weighted time is full, and
// samples recorded while a different goal held the floor — a paused goal
// (limitPaused) or no live goal at all (active:false) — count for nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Scratch lives under /var/tmp (falling back to the OS temp dir); HOME and
// XDG_STATE_HOME are faked and everything is removed on exit.
const scratch = (() => {
  try { return fs.mkdtempSync(path.join("/var/tmp", "constance-devinmetric-paused-")); }
  catch { return fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-paused-")); }
})();
process.env.HOME = scratch;
process.env.XDG_STATE_HOME = path.join(scratch, "state");
fs.mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));

const { sample, summarize } = await import("./constance-devinmetric.mjs");

const T0 = 1_800_000_000_000;
const MIN = 60e3;
const live = { goal: { status: "running" } };
const full = { running: 10, ready: 0, inReview: 0, max: 10 };

// ------------------------------------------------------------ headline cases

// No samples at all: every figure is null and the note says "not available".
let s = summarize([]);
assert.equal(s.note, "not available");
assert.equal(s.filledPct, null);
assert.equal(s.activeMinutes, null);

// All ten slots busy for the whole measured minute: 100% filled.
s = summarize([
  sample({ t: T0, ...live, ...full }),
  sample({ t: T0 + MIN, ...live, ...full }),
]);
assert.equal(s.activeMinutes, 1);
assert.equal(s.filledPct, 100);
assert.equal(s.avgRunning, 10);

// Half the measured time fully filled, half at 5 of 10: filledPct is the
// share of active time ALL slots were filled, so one full span plus one
// half-full span of equal length lands on 50%. The half-full span's five
// empty slots still land in idleMinutes under their cause ("empty": work in
// flight, dry queue).
s = summarize([
  sample({ t: T0, ...live, ...full }),
  sample({ t: T0 + MIN, ...live, running: 5, ready: 0, inReview: 0, max: 10 }),
  sample({ t: T0 + 2 * MIN, ...live, running: 5, ready: 0, inReview: 0, max: 10 }),
]);
assert.equal(s.activeMinutes, 2);
assert.equal(s.filledPct, 50);
assert.equal(s.avgRunning, 7.5, "(10 running + 5 running) / 2 active minutes");
assert.equal(s.idleMinutes.empty, 5, "5 empty slots x the 1 half-full minute");

// ------------------------------------------------------------ other-goal samples

// Samples taken while a different goal held the floor are skipped: a
// limit-paused span (goal.status "paused" or pace "stop") and an inactive
// span (goal done, between goals, active:false) contribute no active time,
// so only the live goal's own full minute is measured — 100%, not diluted.
s = summarize([
  sample({ t: T0, ...live, ...full }),                                    // full, 1 min
  sample({ t: T0 + MIN, goal: { status: "paused" }, running: 0, ready: 0, inReview: 0, max: 10 }), // paused goal: skipped
  sample({ t: T0 + 2 * MIN, active: false, running: 0, ready: 0, inReview: 0, max: 10, cause: "empty" }), // no live goal: skipped
  sample({ t: T0 + 3 * MIN, ...live, ...full }),                          // unweighted tail
]);
assert.equal(s.activeMinutes, 1, "only the live goal's span counts");
assert.equal(s.filledPct, 100);
assert.equal(s.idleMinutes.limits, 0, "the paused span's limits cause is left out");
assert.equal(s.idleMinutes.empty, 0, "the inactive span's empty cause is left out");

// A window that is ONLY other-goal samples has nothing to measure.
s = summarize([
  sample({ t: T0, goal: { status: "paused" }, running: 0, ready: 0, inReview: 0, max: 10 }),
  sample({ t: T0 + MIN, active: false, running: 0, ready: 0, inReview: 0, max: 10, cause: "empty" }),
]);
assert.equal(s.note, "not available");
assert.equal(s.filledPct, null);

console.log("constance-devinmetric.paused.test.mjs: ok");
