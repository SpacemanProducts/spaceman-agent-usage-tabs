// constance-devinmetric: sample() derives running/ready/inReview/max and the
// dominant idle cause from a plain snapshot (explicit fields and `causes`
// win); addSample/readSamples round-trip metric.jsonl and skip torn lines;
// summarize() time-weights each sample to the next (2 min cap), skips
// inactive and limit-paused spans, and reports nulls + "not available" when
// there is nothing to measure; today() reads one day from a dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-home-"));
process.env.HOME = home;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-"));

const { CAUSES, SLOTS, TARGET, AIM, MAX_GAP_MS, sample, addSample, readSamples, metricFile, summarize, today } =
  await import("./constance-devinmetric.mjs");

assert.deepEqual(CAUSES, ["planning", "review", "clash", "empty", "ending", "memory", "limits"]);
assert.equal(SLOTS, 10);
assert.equal(TARGET, 80);
assert.equal(AIM, 90);
assert.equal(MAX_GAP_MS, 120000);

// ------------------------------------------------------------ sample()

// Jobs drive the counts: devin only by default, practice runs excluded.
const jobs = [
  { id: 1, agent: "devin", status: "running" },
  { id: 2, agent: "devin", status: "running" },
  { id: 3, agent: "devin", status: "finished", summary: "did the thing" },
  { id: 4, agent: "devin", status: "finished", summary: "(practice run: logged only)" },
  { id: 5, agent: "grok", status: "running" },
];
let r = sample({ t: 1000, goal: { status: "running" }, jobs, ready: 4, max: 10 });
assert.deepEqual(r, { t: 1000, active: true, limitPaused: false, running: 2, ready: 4, inReview: 1, max: 10, cause: "empty" });

// agent:"*" counts every agent's jobs.
r = sample({ t: 1, agent: "*", jobs });
assert.equal(r.running, 3);
assert.equal(r.inReview, 1);

// Explicit number overrides beat derivation.
r = sample({ t: 1, running: 7, ready: 2, inReview: 1, max: 10, active: true });
assert.equal(r.running, 7);

// ready falls back to readyTasks, then pending queue entries.
r = sample({ t: 1, readyTasks: [{}, {}, {}], jobs: [] });
assert.equal(r.ready, 3);
r = sample({ t: 1, queue: [{ status: "pending" }, { status: "ready" }, {}, { status: "handed" }, "junk", null], jobs: [] });
assert.equal(r.ready, 3);

// goal status drives active/limitPaused; pace "stop" pauses too.
r = sample({ t: 1, goal: { status: "paused" }, jobs: [{ agent: "devin", status: "running" }] });
assert.equal(r.active, true);
assert.equal(r.limitPaused, true);
r = sample({ t: 1, pace: { mode: "stop" }, jobs: [] });
assert.equal(r.limitPaused, true);
r = sample({ t: 1, active: false, limitPaused: false });
assert.equal(r.active, false);

// Empty snapshot: inactive, no work, all zero, cause "empty".
r = sample({ t: 5 });
assert.deepEqual(r, { t: 5, active: false, limitPaused: false, running: 0, ready: 0, inReview: 0, max: 10, cause: "empty" });

// cause is null once every slot is filled.
r = sample({ t: 1, running: 6, ready: 3, inReview: 1, max: 10 });
assert.equal(r.cause, null);
r = sample({ t: 1, running: 12, ready: 0, inReview: 0, max: 10 });
assert.equal(r.cause, null, "over-filled still has no empty slots");

// Held jobs explain idle slots by their heldReason.
r = sample({ t: 1, goal: { status: "running" }, max: 4,
  jobs: [{ agent: "devin", status: "held", heldReason: "low memory: 1.0 GiB free" },
         { agent: "devin", status: "held", heldReason: "low memory: 1.1 GiB free" },
         { agent: "devin", status: "held", heldReason: "agent at its copy cap" }] });
assert.equal(r.cause, "memory", "two memory holds beat one limit hold");

r = sample({ t: 1, goal: { status: "running" }, max: 3,
  jobs: [{ agent: "devin", status: "held", heldReason: "files overlap with job 7" },
         { agent: "devin", status: "held", heldReason: "files overlap with job 9" }] });
assert.equal(r.cause, "clash", "two clash holds beat the one leftover empty slot");

// Limit-paused snapshots blame limits for every empty slot.
r = sample({ t: 1, limitPaused: true, max: 10, running: 0 });
assert.equal(r.cause, "limits");

// A finished-awaiting-review backlog reads as the review cause.
r = sample({ t: 1, goal: { status: "running" }, max: 5,
  jobs: [{ agent: "devin", status: "finished" }, { agent: "devin", status: "finished" }, { agent: "devin", status: "finished" }] });
assert.equal(r.cause, "review");

// Nothing running, queued or finished on a live goal: she is planning.
r = sample({ t: 1, goal: { status: "running" }, max: 5, jobs: [] });
assert.equal(r.cause, "planning");

// A dry queue with work in flight is simply empty.
r = sample({ t: 1, goal: { status: "running" }, max: 5,
  jobs: [{ agent: "devin", status: "running" }] });
assert.equal(r.cause, "empty");

// ending flag claims all leftover idle.
r = sample({ t: 1, goal: { status: "running" }, max: 5, ending: true,
  jobs: [{ agent: "devin", status: "running" }] });
assert.equal(r.cause, "ending");

// Explicit causes: string, array (mode) and {cause: count} all win.
r = sample({ t: 1, max: 5, running: 0, causes: "clash" });
assert.equal(r.cause, "clash");
r = sample({ t: 1, max: 5, running: 0, causes: ["memory", "memory", "review"] });
assert.equal(r.cause, "memory");
r = sample({ t: 1, max: 5, running: 0, causes: { planning: 1, limits: 4, empty: 2 } });
assert.equal(r.cause, "limits");
r = sample({ t: 1, max: 5, running: 0, causes: "bogus", jobs: [] });
assert.equal(r.cause, "empty", "an unknown explicit cause falls back to inference");

// ------------------------------------------------------------ file round-trip

const f = metricFile(dir);
assert.equal(f, path.join(dir, "metric.jsonl"));
assert.deepEqual(readSamples(dir), [], "missing file -> []");

const recs = [sample({ t: 1000, active: true, running: 3, ready: 2, inReview: 1, max: 10, cause: "empty" }),
  sample({ t: 2000, active: true, running: 10, ready: 0, inReview: 0, max: 10, cause: null })];
for (const rec of recs) addSample(dir, rec);
// A torn last line and a blank line are ignored on read.
fs.appendFileSync(f, '{"t":3000,"active":tr\n\n');
const back = readSamples(dir);
assert.equal(back.length, 2);
assert.deepEqual(back[0], recs[0]);
assert.deepEqual(back[1], recs[1]);

// ------------------------------------------------------------ summarize()

const T0 = 1_800_000_000_000;
const mk = (min, over = {}) => ({ t: T0 + min * 60e3, active: true, limitPaused: false,
  running: 4, ready: 3, inReview: 1, max: 10, cause: "empty", ...over });

// No samples / junk -> nulls and "not available", never zeros.
for (const input of [[], null, undefined, "x", [{}], [{ t: "bad"}]]) {
  const s = summarize(input);
  assert.equal(s.filledPct, null);
  assert.equal(s.avgRunning, null);
  assert.equal(s.activeMinutes, null);
  assert.equal(s.success, null);
  assert.equal(s.note, "not available");
  assert.deepEqual(s.idleMinutes, Object.fromEntries(CAUSES.map((k) => [k, null])));
  assert.equal(s.target, 80);
  assert.equal(s.aim, 90);
}

// One sample measures nothing (no next sample to weight against).
assert.equal(summarize([mk(0)]).note, "not available");

// Two samples 1 min apart, all 10 slots filled: 1 active minute at 100%.
let s = summarize([mk(0, { running: 10, ready: 0, inReview: 0, cause: null }), mk(1)]);
assert.equal(s.activeMinutes, 1);
assert.equal(s.filledPct, 100);
assert.equal(s.avgRunning, 10);
assert.equal(s.success, true, "full slots and >= 8 running Devins");
assert.equal(s.samples, 2);

// Default mk(): filled = 4+3+1 = 8 of 10 -> not full; 2 idle slot-minutes.
s = summarize([mk(0), mk(1)]);
assert.equal(s.filledPct, 0);
assert.equal(s.avgRunning, 4);
assert.equal(s.activeMinutes, 1);
assert.equal(s.idleMinutes.empty, 2);
assert.equal(s.idleMinutes.memory, 0);
assert.equal(s.success, false);

// Gaps cap at 2 minutes: a 10-minute hole only weighs 2.
s = summarize([mk(0), mk(10)]);
assert.equal(s.activeMinutes, 2);

// Inactive and limit-paused samples contribute nothing; all-paused -> n/a.
s = summarize([mk(0, { active: false }), mk(1), mk(2)]);
assert.equal(s.activeMinutes, 1, "only the middle sample's minute counts");
s = summarize([mk(0, { limitPaused: true }), mk(1, { limitPaused: true })]);
assert.equal(s.note, "not available");

// Idle minutes split by cause across samples (the last sample is unweighted).
s = summarize([
  mk(0, { running: 10, ready: 0, inReview: 0, cause: "review" }),
  mk(1, { running: 0, ready: 0, inReview: 0, cause: "memory", max: 4 }),
  mk(2, { running: 0, ready: 0, inReview: 0, cause: "planning", max: 4 }),
  mk(3),
]);
assert.equal(s.activeMinutes, 3);
assert.equal(s.idleMinutes.memory, 4, "4 empty slots x 1 min");
assert.equal(s.idleMinutes.planning, 4);
assert.equal(s.idleMinutes.review, 0, "the review sample had no empty slots");

// from/to filter on t (inclusive both ends).
const win = [mk(-5), mk(0), mk(1), mk(30)];
s = summarize(win, { from: T0, to: T0 + 60e3 });
assert.equal(s.samples, 2, "t=-5 and t=+30 dropped, t=to kept");
assert.equal(s.activeMinutes, 1);

// Unsorted input is sorted before weighting.
s = summarize([mk(2), mk(0), mk(1)]);
assert.equal(s.activeMinutes, 2);

// ------------------------------------------------------------ today()

const todayDir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-today-"));
assert.equal(today(todayDir).note, "not available", "empty dir -> not available");
const noon = new Date(); noon.setHours(12, 0, 0, 0);
addSample(todayDir, { t: noon.getTime() - 60e3, active: true, running: 10, ready: 0, inReview: 0, max: 10, cause: null });
addSample(todayDir, { t: noon.getTime(), active: true, running: 10, ready: 0, inReview: 0, max: 10, cause: null });
addSample(todayDir, { t: noon.getTime() - 26 * 3600e3, active: true, running: 0, ready: 0, inReview: 0, max: 10, cause: "empty" }); // yesterday: excluded
s = today(todayDir, noon.getTime() + 1000);
assert.equal(s.activeMinutes, 1);
assert.equal(s.filledPct, 100);
assert.equal(s.avgRunning, 10);
