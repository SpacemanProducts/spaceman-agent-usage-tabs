// Low-noise stuck rules (constance-stuck.mjs, job 371): limits come from each agent's
// own job history, the owner is told only when quiet AND slow coincide or the process
// is gone without a done file, the flag clears on finish, and false alarms are counted.
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-stuck13-"));

const { p90, limitsFor, assessJob, finishJob, falseAlarms, recordFalseAlarm,
  MIN_HISTORY, QUIET_FLOOR_MS, DEVIN_QUIET_FLOOR_MS, IDLE_MS, MIN_EXPECTED_MS } = await import("./constance-stuck.mjs");

const MIN = 60e3, now = 1_000_000_000_000;
const job = (over = {}) => ({ id: 1, status: "running", startedAt: now - 10 * MIN, ...over });

// p90: nearest rank, ignores junk.
assert.equal(p90([]), 0);
assert.equal(p90([5, 1, 9, 3]), 9);
assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
assert.equal(p90(["x", -1, 0, 7]), 7);

// limitsFor with too little history (< MIN_HISTORY jobs): the current floors.
{
  const l = limitsFor("grok", [10 * MIN, 12 * MIN]);
  assert.equal(l.jobs, 2);
  assert.equal(l.quietMs, QUIET_FLOOR_MS);
  assert.equal(l.slowMs, 2 * Math.max(11 * MIN, MIN_EXPECTED_MS), "2x avg floored at MIN_EXPECTED_MS");
  const none = limitsFor("grok", []);
  assert.equal(none.slowMs, null, "no history, no average: no slow limit");
  assert.equal(none.quietMs, QUIET_FLOOR_MS);
  // A scorecard row still gives an average for the slow floor.
  const row = limitsFor("grok", { avgMs: 20 * MIN });
  assert.equal(row.slowMs, 40 * MIN);
  assert.equal(row.quietMs, QUIET_FLOOR_MS);
  // Devin's quiet floor is 45 min even with little history.
  assert.equal(limitsFor("devin", []).quietMs, DEVIN_QUIET_FLOOR_MS);
  assert.equal(limitsFor("Devin 2", [1]).quietMs, DEVIN_QUIET_FLOOR_MS);
}

// limitsFor with enough history: slow = max(p90*1.5, 2x avg), quiet = max(p90 gap, floor).
{
  const durations = [10, 11, 11, 12, 12, 12, 12, 13, 13, 14].map((m) => m * MIN); // avg 12, p90 13
  const quietGaps = [5, 6, 5, 7, 6, 8, 5, 6, 7, 6].map((m) => m * MIN);               // p90 7
  const l = limitsFor("grok", { durations, quietGaps });
  assert.equal(l.jobs, 10);
  assert.equal(l.slowMs, Math.max(13 * MIN * 1.5, 2 * 12 * MIN), "2x avg wins here");
  assert.equal(l.quietMs, QUIET_FLOOR_MS, "p90 quiet gap (7 min) loses to the 15 min floor");
  // A chatty agent's own quiet gaps raise the quiet limit above the floor.
  const chatty = limitsFor("grok", { durations, quietGaps: quietGaps.map((q) => q + 20 * MIN) });
  assert.equal(chatty.quietMs, 27 * MIN, "p90 quiet gap 27 min beats the floor");
  // Devin's floor is 45 min no matter the history.
  const d = limitsFor("devin", { durations, quietGaps });
  assert.equal(d.quietMs, DEVIN_QUIET_FLOOR_MS);
  // Scorecard recent entries ({ ms }) work as history too.
  const card = { agents: { grok: { avgMs: 12 * MIN, recent: durations.map((ms, i) => ({ ms, quietMs: quietGaps[i] })) } } };
  const c = limitsFor("grok", card);
  assert.equal(c.jobs, 10);
  assert.equal(c.slowMs, l.slowMs);
  assert.equal(c.quietMs, QUIET_FLOOR_MS);
  // Job-like objects with startedAt/finishedAt give durations.
  const jobs = durations.map((ms, i) => ({ startedAt: (i + 1) * 1000, finishedAt: (i + 1) * 1000 + ms, quietMs: quietGaps[i] }));
  assert.equal(limitsFor("grok", jobs).jobs, 10);
}

// assessJob: quiet alone or slow alone flags the card but does NOT notify.
{
  const limits = { slowMs: 30 * MIN, quietMs: 15 * MIN };
  // Quiet 20 min and 40 min in (over the 30 min slow limit): notify.
  let r = assessJob(job({ startedAt: now - 40 * MIN }), { now, limits, activityAt: now - 20 * MIN });
  assert.equal(r.stuck, true); assert.equal(r.quiet, true); assert.equal(r.slow, true);
  assert.equal(r.notify, true, "quiet AND slow notifies");
  assert.match(r.reason, /quiet for 20 min/); assert.match(r.reason, /over its usual 30 min/);
  // Quiet (16 min silent) but not slow (20 min in): flagged, silent.
  r = assessJob(job({ startedAt: now - 20 * MIN }), { now, limits, activityAt: now - 16 * MIN });
  assert.equal(r.stuck, true); assert.equal(r.notify, false);
  // Slow but still active: flagged, silent.
  r = assessJob(job({ startedAt: now - 40 * MIN }), { now, limits, activityAt: now });
  assert.equal(r.stuck, true); assert.equal(r.slow, true); assert.equal(r.notify, false);
  // Neither: clean.
  r = assessJob(job({ startedAt: now - 10 * MIN }), { now, limits, activityAt: now });
  assert.deepEqual([r.stuck, r.notify], [false, false]);
  // Process gone without a done file: notify even when neither quiet nor slow.
  r = assessJob(job({ startedAt: now - 2 * MIN }), { now, limits, activityAt: now, procAlive: false, doneFile: false });
  assert.equal(r.gone, true); assert.equal(r.stuck, true); assert.equal(r.notify, true);
  r = assessJob(job({ startedAt: now - 2 * MIN }), { now, limits, activityAt: now, procAlive: false, doneFile: true });
  assert.equal(r.gone, false); assert.equal(r.stuck, false);
  // Overrides and fallback expected still work.
  r = assessJob(job({ startedAt: now - 40 * MIN }), { now, activityAt: now, expected: 6 * MIN });
  assert.equal(r.slow, true, "2x expected fallback");
  assert.equal(r.notify, false);
  // Non-running / unstarted jobs are never stuck.
  for (const j of [null, job({ status: "finished" }), job({ status: "waiting" }), job({ startedAt: 0 })])
    assert.equal(assessJob(j, { now, limits }).stuck, false);
}

// finishJob clears the stuck flag; falseAlarms counts flagged jobs that finished by themselves.
{
  const j = job({ stuck: { kind: "idle", reason: "x" }, activity: { sig: "s", at: 1 } });
  finishJob(j, { now, doneFile: true });
  assert.equal(j.status, "finished"); assert.equal(j.finishedAt, now);
  assert.equal(j.stuck, undefined); assert.equal(j.activity, undefined);
  assert.equal(j.doneSource, "done-file");

  const flagged = { id: 1, status: "finished", finishedAt: now, doneSource: "done-file", stuck: { reason: "x" } };
  const jobs = [
    flagged,
    { id: 2, status: "finished", finishedAt: now, doneSource: "done-file" },                       // never flagged
    { id: 3, status: "finished", finishedAt: now, source: "exit", stuck: { reason: "x" } },          // no done file
    { id: 4, status: "finished", finishedAt: now, doneSource: "done-file", stuck: { reason: "x" }, handedFrom: { agent: "grok" } }, // Opus finished it
    { id: 5, status: "finished", finishedAt: now, doneSource: "done-file", stuck: { reason: "x" }, stoppedAt: now }, // stopped
    { id: 6, status: "running", stuck: { reason: "x" } },                                            // still running
    { id: 7, status: "finished", finishedAt: now, doneFile: true, stuck: { reason: "x" } },          // doneFile marker
    flagged,                                                                                         // same id twice: counts once
  ];
  assert.equal(falseAlarms(jobs), 2, "jobs 1 and 7");
  // recordFalseAlarm stamps the job, clears stuck, and still counts.
  const rec = recordFalseAlarm({ id: 9, status: "finished", doneSource: "done-file", stuck: { reason: "x" } }, now);
  assert.equal(rec.stuck, undefined); assert.equal(rec.stuckFalseAlarm.at, now);
  assert.equal(falseAlarms([rec]), 1);
  assert.equal(falseAlarms([]), 0);
  assert.equal(falseAlarms(null), 0);
}

console.log("constance-stuck13: ok");
