// Per-goal productivity record: build() turns caller-supplied numbers into one
// honest record (null + `missing` when a number isn't known, never a guess);
// parseClaudeUsage sums claude json/stream-json usage blocks (assistant
// messages win over the result total); save/lastN round-trip
// productivity-<goalId>.json files; compare() scores each number against the
// previous average as better/worse/same. Target is 10M free tokens per 1%.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-productivity-home-"));
process.env.HOME = home;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-productivity-"));

const { FREE_TOKENS_TARGET, ACCOUNT_NOTE, parseClaudeUsage, build, save, lastN, compare, productivityFile } =
  await import("./constance-productivity.mjs");

assert.equal(FREE_TOKENS_TARGET, 10e6, "target raised from 5M to 10M");
assert.ok(ACCOUNT_NOTE.includes("owner"), "the note names the owner's own use");

// ---- parseClaudeUsage -------------------------------------------------------

const stream = [
  JSON.stringify({ type: "system", subtype: "init" }),
  JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 5 } } }),
  JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 200, output_tokens: 80, cache_creation_input_tokens: 0, cache_read_input_tokens: 20 } } }),
  // the result event repeats the grand total; assistant messages already counted it
  JSON.stringify({ type: "result", usage: { input_tokens: 300, output_tokens: 130, cache_creation_input_tokens: 10, cache_read_input_tokens: 25 } }),
].join("\n");
const u = parseClaudeUsage(stream);
assert.deepEqual(u, { runs: 2, input: 300, output: 130, cacheRead: 25, cacheWrite: 10, total: 465 },
  "assistant usages win; the result total is not double-counted");

// A single --output-format json object (no assistant events) still counts.
const single = JSON.stringify({ type: "result", usage: { input_tokens: 7, output_tokens: 3 } });
assert.equal(parseClaudeUsage(single).total, 10);
assert.equal(parseClaudeUsage(single).runs, 1);

// Array input, junk lines and empty text give honest zeros.
assert.equal(parseClaudeUsage([stream, single]).total, 475);
assert.deepEqual(parseClaudeUsage("not json\n{bad"), { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
assert.equal(parseClaudeUsage(null).total, 0);
assert.equal(parseClaudeUsage(["", null, 42]).total, 0);

// ---- build: full inputs -----------------------------------------------------

const jobs = [
  { id: 1, agent: "devin", status: "accepted", startedAt: 1000, finishedAt: 1000 + 30 * 60e3, tokens: 50000 },
  { id: 2, agent: "grok", status: "sent back", startedAt: 2000, finishedAt: 2000 + 30 * 60e3, tokens: { n: 20000 } },
  { id: 3, agent: "devin", status: "accepted", startedAt: 3000, finishedAt: 3000 + 60 * 60e3 },   // no tokens -> can't tell
];
const metric = { idleMinutes: 12, cause: "rate-limit" };
const rec = build({
  goalId: "g-1", at: 5000, durationMs: 2 * 3600e3,
  jobs, devinMetric: metric, idleCauses: { waits: 2 },
  freeTokens: 250e6, sessionPct: 20, steps: 4,
  claudeLogs: [stream],
  stuckAlarms: [{ id: 1, falseAlarm: true }, { id: 2 }, { id: 3, outcome: "false" }],
});
assert.equal(rec.goalId, "g-1");
assert.equal(rec.jobsPerHour, 1.5, "3 launched jobs over 2 h");
assert.equal(rec.jobsSentBack, 1);
assert.equal(rec.devinTokens, null, "one Devin job reported no tokens -> can't tell, not a partial sum");
assert.deepEqual(rec.devinMetric, metric, "summarize() output passes through untouched");
assert.deepEqual(rec.idleCauses, { waits: 2 });
assert.equal(rec.leadChef.total, 465);
assert.equal(rec.leadChef.steps, 4);
assert.equal(rec.leadChef.perStep, 465 / 4);
assert.equal(rec.freeTokensPerPct, 250e6 / 20);
assert.equal(rec.stuckFalseAlarms, 2);
assert.equal(rec.freeTokensTarget, 10e6);
assert.equal(rec.note, ACCOUNT_NOTE);
assert.ok(rec.missing.includes("devinTokens"));
assert.ok(!rec.missing.includes("jobsPerHour"));

// ---- build: honest nulls ----------------------------------------------------

const empty = build({ goalId: "g-2" });
for (const k of ["jobsPerHour", "jobsSentBack", "devinTokens", "freeTokensPerPct", "stuckFalseAlarms"]) {
  assert.equal(empty[k], null, `${k} is null without inputs`);
  assert.ok(empty.missing.includes(k));
}
assert.equal(empty.leadChef, null);
assert.ok(empty.missing.includes("leadChefPerStep"));
assert.equal(empty.devinMetric, null);
assert.equal(empty.note, ACCOUNT_NOTE, "even an empty record carries the account note");

// Devin tokens: explicit wins; no Devin jobs is a real 0; all-reported sums.
assert.equal(build({ jobs, devinTokens: 9e6 }).devinTokens, 9e6);
assert.equal(build({ jobs: [{ agent: "grok", tokens: 5 }] }).devinTokens, 0);
assert.equal(build({ jobs: [{ agent: "devin", tokens: 100 }, { agent: "devin", tokens: { n: 50 } }] }).devinTokens, 150);
assert.equal(build({ jobs: [{ agent: "devin" }] }).devinTokens, null);

// jobsPerHour falls back to the jobs' own span; no clock -> null.
const span = build({ jobs: [
  { agent: "grok", startedAt: 0, finishedAt: 3600e3 },
  { agent: "grok", startedAt: 1800e3, finishedAt: 3600e3 },
] });
assert.equal(span.jobsPerHour, 2, "2 jobs over the 1 h span");
assert.equal(build({ jobs: [{ agent: "grok" }] }).jobsPerHour, null);
assert.equal(build({ jobs: [], durationMs: 3600e3 }).jobsPerHour, 0, "a goal with no jobs ran 0/hour");

// stuckAlarms as a bare count, and freeTokensPerPct needs a positive pct.
assert.equal(build({ stuckAlarms: 3 }).stuckFalseAlarms, 3);
assert.equal(build({ freeTokens: 5e6, sessionPct: 0 }).freeTokensPerPct, null);
assert.equal(build({ freeTokens: 5e6 }).freeTokensPerPct, null);

// ---- save / lastN ------------------------------------------------------------

const f1 = save(dir, { ...rec, goalId: "a b/c" });
assert.equal(path.basename(f1), "productivity-a_b_c.json", "goalId is filename-safe");
assert.equal(productivityFile(dir, "x"), path.join(dir, "productivity-x.json"));
save(dir, { ...rec, goalId: "g-old", at: 1, jobsPerHour: 1 });
save(dir, { ...rec, goalId: "g-new", at: 2, jobsPerHour: 3 });
fs.writeFileSync(path.join(dir, "productivity-broken.json"), "{oops");
fs.writeFileSync(path.join(dir, "unrelated.json"), "{}");

const all = lastN(dir);
assert.equal(all.length, 3, "broken and unrelated files skipped");
assert.deepEqual(all.map((r) => r.at), [5000, 2, 1], "newest first");
assert.equal(all[1].goalId, "g-new");
assert.equal(lastN(dir, 1).length, 1);
assert.deepEqual(lastN(path.join(dir, "nope")), []);

// ---- compare -----------------------------------------------------------------

const base = build({ goalId: "g-1", at: 3, durationMs: 3600e3, jobs: [
  { agent: "devin", startedAt: 0, finishedAt: 1800e3, tokens: 100 },
  { agent: "grok", startedAt: 0, finishedAt: 1800e3 },
], freeTokens: 100e6, sessionPct: 10, steps: 2, claudeLogs: single,
  stuckAlarms: [{ falseAlarm: true }] });
const c = compare(base, [
  { ...base, at: 2, jobsPerHour: 1, jobsSentBack: 2, devinTokens: 50, leadChef: { perStep: 20 }, freeTokensPerPct: 5e6, stuckFalseAlarms: 4 },
  { ...base, at: 1, jobsPerHour: 3, jobsSentBack: 0, devinTokens: 150, leadChef: { perStep: 10 }, freeTokensPerPct: 15e6, stuckFalseAlarms: 0 },
  { ...base, goalId: "other", at: 0, jobsPerHour: 99 },   // other goals don't count
]);
assert.equal(c.target, 10e6);
assert.equal(c.note, ACCOUNT_NOTE);
const m = c.metrics;
assert.equal(m.jobsPerHour.value, 2);
assert.equal(m.jobsPerHour.prevAvg, 2, "(1+3)/2");
assert.equal(m.jobsPerHour.verdict, "same");
assert.equal(m.jobsSentBack.value, 0);
assert.equal(m.jobsSentBack.prevAvg, 1);
assert.equal(m.jobsSentBack.verdict, "better", "fewer send-backs is better");
assert.equal(m.devinTokens.value, 100);
assert.equal(m.devinTokens.prevAvg, 100);
assert.equal(m.devinTokens.verdict, "same");
assert.equal(m.leadChefPerStep.value, 5, "single-json usage total 10 / 2 steps");
assert.equal(m.leadChefPerStep.prevAvg, 15);
assert.equal(m.leadChefPerStep.verdict, "better", "cheaper Lead Chef steps are better");
assert.equal(m.freeTokensPerPct.value, 10e6);
assert.equal(m.freeTokensPerPct.prevAvg, 10e6);
assert.equal(m.freeTokensPerPct.verdict, "same");
assert.equal(m.stuckFalseAlarms.value, 1);
assert.equal(m.stuckFalseAlarms.prevAvg, 2);
assert.equal(m.stuckFalseAlarms.verdict, "better");

// worse direction and unknown verdicts.
const worse = compare({ ...base, jobsSentBack: 5, leadChef: { perStep: 30 } }, [base]);
assert.equal(worse.metrics.jobsSentBack.verdict, "worse");
assert.equal(worse.metrics.leadChefPerStep.verdict, "worse");
const unknown = compare({ ...base, jobsPerHour: null }, []);
assert.equal(unknown.metrics.jobsPerHour.verdict, "unknown");
assert.equal(unknown.metrics.jobsPerHour.prevAvg, null);
assert.equal(unknown.note, ACCOUNT_NOTE);
assert.equal(compare(base, null).metrics.jobsPerHour.verdict, "unknown", "no history -> unknown");

fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-productivity: tests passed");
