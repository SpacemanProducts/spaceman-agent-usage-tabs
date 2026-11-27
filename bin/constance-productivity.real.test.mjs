// constance-productivity: build() turns a goal's job records into an honest
// productivity record — jobs/hour from durationMs, sent-back count, Devin
// tokens summed from the Devin jobs (explicit devinTokens wins), stuck
// false-alarm count, freeTokensPerPct only when both sides are known, and
// FREE_TOKENS_TARGET/ACCOUNT_NOTE on every record. Unknown numbers stay null
// and land in `missing`. save()/lastN() round-trip productivity-<goalId>.json
// and compare() diffs a record against the same goal's earlier records.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = (prefix) => {
  try { return fs.mkdtempSync(path.join("/var/tmp", prefix)); }
  catch { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
};
const home = tmp("constance-prod-home-");
process.env.HOME = home;
process.env.XDG_STATE_HOME = tmp("constance-prod-state-");
const dir = tmp("constance-prod-");

const { FREE_TOKENS_TARGET, ACCOUNT_NOTE, build, save, lastN, productivityFile, compare } =
  await import("./constance-productivity.mjs");

const T0 = 1_800_000_000_000;
const H = 3600e3;

// ------------------------------------------------------------ build()

// Four jobs over a 2-hour goal: one sent back, one merged, 15M Devin tokens.
const jobs = [
  { id: 1, agent: "devin", status: "finished", startedAt: T0, finishedAt: T0 + 0.5 * H, tokens: { n: 4e6 } },
  { id: 2, agent: "devin", status: "sent back", startedAt: T0 + 0.5 * H, finishedAt: T0 + H, tokens: { n: 6e6 } },
  { id: 3, agent: "devin", status: "merged", startedAt: T0 + H, finishedAt: T0 + 1.5 * H, tokens: 5e6 },
  { id: 4, agent: "grok", status: "finished", startedAt: T0 + 1.5 * H, finishedAt: T0 + 2 * H },
];
// Four jobs with startedAt over durationMs = 2 h -> 2 jobs/hour; grok counts
// toward jobs/hour but not toward Devin tokens.
const stuckAlarms = [
  { id: "a", outcome: "false" },
  { id: "b", falseAlarm: true },
  { id: "c", wasFalseAlarm: true },
  { id: "d" }, // a real stuck alarm, not counted
];

const rec = build({
  goalId: "goal-1",
  at: T0,
  durationMs: 2 * H,
  jobs,
  stuckAlarms,
});

assert.equal(rec.goalId, "goal-1");
assert.equal(rec.jobsPerHour, 2, "4 jobs with startedAt over 2 hours");
assert.equal(rec.jobsSentBack, 1, '"sent back" status counts once');
assert.equal(rec.devinTokens, 15e6, "Devin jobs' tokens summed; grok's absence adds nothing");
assert.equal(rec.stuckFalseAlarms, 3, "three false-alarm records, the real one excluded");
assert.equal(rec.freeTokensPerPct, null, "no freeTokens/sessionPct -> null, never guessed");
assert.equal(rec.devinMetric, null);
assert.equal(rec.idleCauses, null);
assert.equal(rec.freeTokensTarget, FREE_TOKENS_TARGET);
assert.equal(FREE_TOKENS_TARGET, 10e6, "10M free tokens per 1% of session");
assert.equal(rec.note, ACCOUNT_NOTE);
assert.ok(rec.note.includes("whole Claude account"), "the account note is honest about scope");
assert.deepEqual(rec.missing.sort(), ["freeTokensPerPct", "leadChefPerStep"].sort(),
  "unknown numbers are listed in missing; devinMetric/idleCauses stay null but are not metrics");

// freeTokensPerPct only exists when both sides are known.
const withPct = build({ goalId: "goal-1", at: T0, durationMs: H, jobs: [], freeTokens: 30e6, sessionPct: 3 });
assert.equal(withPct.freeTokensPerPct, 10e6, "30M free tokens / 3% session = the 10M-per-1% target");
assert.equal(withPct.jobsPerHour, 0, "an empty job list over a known duration is 0, not null");
assert.ok(!withPct.missing.includes("freeTokensPerPct"));

// Explicit devinTokens beats the per-job sum; a Devin job with no token count
// is "can't tell" (null + missing), not 0.
const explicit = build({ goalId: "g", jobs, devinTokens: 42 });
assert.equal(explicit.devinTokens, 42);
const noTokens = build({ goalId: "g", jobs: [{ agent: "devin", status: "finished", startedAt: T0 }] });
assert.equal(noTokens.devinTokens, null);
assert.ok(noTokens.missing.includes("devinTokens"));

// ------------------------------------------------------------ save/lastN/compare

const file = save(dir, rec);
assert.equal(file, productivityFile(dir, "goal-1"));
assert.equal(file, path.join(dir, "productivity-goal-1.json"));
assert.ok(fs.existsSync(file));
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), rec, "save round-trips the record");
assert.equal(lastN(dir, 5).length, 1);
assert.equal(lastN(dir, 5)[0].goalId, "goal-1");
assert.deepEqual(lastN(path.join(dir, "nope")), [], "missing dir -> []");

// Save a second, better record under the same goal id (same file, newer `at`).
const rec2 = build({
  goalId: "goal-1",
  at: T0 + H,
  durationMs: H,
  jobs: [
    { agent: "devin", status: "finished", startedAt: T0, finishedAt: T0 + 0.5 * H, tokens: { n: 8e6 } },
    { agent: "devin", status: "finished", startedAt: T0 + 0.5 * H, finishedAt: T0 + H, tokens: { n: 7e6 } },
    { agent: "grok", status: "finished", startedAt: T0, finishedAt: T0 + H },
    { agent: "devin", status: "finished", startedAt: T0, finishedAt: T0 + H },
  ],
  stuckAlarms: [],
  freeTokens: 20e6,
  sessionPct: 2,
});
assert.equal(rec2.jobsPerHour, 4, "4 jobs over 1 hour");
assert.equal(rec2.jobsSentBack, 0);
assert.equal(rec2.devinTokens, null, "the token-less Devin job makes the sum 'can't tell' -> null");
assert.equal(rec2.stuckFalseAlarms, 0);
save(dir, rec2); // same goal id -> same file, now holding the newer record
assert.equal(rec2.freeTokensPerPct, 10e6);

// The earlier record was captured before the overwrite; compare() must diff
// rec2 against it (and only same-goal records count).
const earlier = [rec];
const cmp = compare(rec2, [...earlier, { goalId: "other", jobsSentBack: 99, jobsPerHour: 99 }]);
assert.equal(cmp.goalId, "goal-1");
assert.equal(cmp.target, FREE_TOKENS_TARGET);
assert.equal(cmp.note, ACCOUNT_NOTE);
assert.equal(cmp.metrics.jobsPerHour.prevAvg, rec.jobsPerHour);
assert.equal(cmp.metrics.jobsPerHour.verdict, "better", "4/h beats 2/h");
assert.equal(cmp.metrics.jobsSentBack.prevAvg, 1);
assert.equal(cmp.metrics.jobsSentBack.verdict, "better", "0 sent back beats 1");
assert.equal(cmp.metrics.devinTokens.value, null, "rec2's Devin tokens are unknown");
assert.equal(cmp.metrics.devinTokens.prevAvg, 15e6);
assert.equal(cmp.metrics.devinTokens.verdict, "unknown", "no value -> unknown, never guessed");
assert.equal(cmp.metrics.stuckFalseAlarms.prevAvg, 3);
assert.equal(cmp.metrics.stuckFalseAlarms.verdict, "better");
assert.equal(cmp.metrics.freeTokensPerPct.value, 10e6);
assert.equal(cmp.metrics.freeTokensPerPct.prevAvg, null, "rec1 had no freeTokensPerPct");
assert.equal(cmp.metrics.freeTokensPerPct.verdict, "unknown");
assert.equal(cmp.metrics.leadChefPerStep.verdict, "unknown");

// After the second save the dir holds only the newest record for the goal.
const newest = lastN(dir, 5);
assert.equal(newest.length, 1);
assert.equal(newest[0].at, rec2.at);
const selfCmp = compare(rec2, newest);
assert.equal(selfCmp.metrics.jobsPerHour.verdict, "same", "comparing a record to itself is 'same'");

// A different goal id never feeds the previous average.
const foreign = compare({ ...rec2, goalId: "goal-2" }, [rec]);
assert.equal(foreign.metrics.jobsPerHour.prevAvg, null);
assert.equal(foreign.metrics.jobsPerHour.verdict, "unknown");

fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(process.env.XDG_STATE_HOME, { recursive: true, force: true });
console.log("constance-productivity.real.test.mjs: ok");
