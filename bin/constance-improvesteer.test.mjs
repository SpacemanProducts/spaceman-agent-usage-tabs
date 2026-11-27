// constance-improvesteer: compare(prev, cur) diffs two productivity records —
// higher is better for jobsPerHour/devinTokens/metric.filledPct/metric.avgDevins,
// lower for sentBack; any side that is 'not available', null or missing makes
// that number's better/delta null so nothing is guessed. verdict(fix, cmp)
// maps fix.number (or the fix string itself, "metric."-prefixed, any case) to
// 'helped' | 'hurt' | 'no change' | 'not measurable'. Malformed input never throws.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-improvesteer-home-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "constance-improvesteer-"));
process.env.HOME = home;
process.chdir(scratch);

const { compare, verdict } = await import("./constance-improvesteer.mjs");

const full = {
  jobsPerHour: 2,
  sentBack: 3,
  devinTokens: 1e6,
  metric: { filledPct: 50, avgDevins: 2 },
};

// ---- compare: directions ----------------------------------------------------

const up = compare(full, { ...full, jobsPerHour: 4 });
assert.equal(up.jobsPerHour.better, true, "jobsPerHour rising is better");
assert.equal(up.jobsPerHour.delta, 2);
const down = compare(full, { ...full, jobsPerHour: 1 });
assert.equal(down.jobsPerHour.better, false, "jobsPerHour falling is worse");

const sentBack = compare(full, { ...full, sentBack: 1 });
assert.equal(sentBack.sentBack.better, true, "sentBack falling is better");
assert.equal(sentBack.sentBack.delta, -2);
assert.equal(compare(full, { ...full, sentBack: 5 }).sentBack.better, false);

const metric = compare(
  { metric: { filledPct: 40, avgDevins: 1 } },
  { metric: { filledPct: 60, avgDevins: 3 } },
);
assert.equal(metric.filledPct.better, true);
assert.equal(metric.avgDevins.better, true);
assert.equal(metric.devinTokens.better, null, "missing both sides is not measurable");

// ---- compare: unmeasurable sides ---------------------------------------------

for (const bad of ["not available", null, undefined, "junk", Number.NaN]) {
  const c = compare({ ...full, jobsPerHour: bad }, { ...full, jobsPerHour: 4 });
  assert.equal(c.jobsPerHour.before, null);
  assert.equal(c.jobsPerHour.delta, null);
  assert.equal(c.jobsPerHour.better, null, `before=${bad} must stay unknown`);
  const c2 = compare({ ...full, jobsPerHour: 4 }, { ...full, jobsPerHour: bad });
  assert.equal(c2.jobsPerHour.after, null);
  assert.equal(c2.jobsPerHour.better, null, `after=${bad} must stay unknown`);
}
// A { value: n } wrapper is unwrapped; junk wrappers are not.
assert.equal(compare({ jobsPerHour: { value: 3 } }, { jobsPerHour: 5 }).jobsPerHour.better, true);
assert.equal(compare({ jobsPerHour: { value: "x" } }, full).jobsPerHour.before, null);
// Non-object records never throw and read as all-null.
const junk = compare(null, "nope");
assert.ok(Object.values(junk).every((e) => e.better === null && e.delta === null));

// ---- verdict ------------------------------------------------------------------

const cmp = compare(full, { ...full, jobsPerHour: 5, sentBack: 1 });
assert.equal(verdict({ number: "jobsPerHour" }, cmp), "helped");
assert.equal(verdict({ number: "sentBack" }, cmp), "helped");
assert.equal(verdict("jobsPerHour", cmp), "helped", "a bare string fix works");

const hurt = compare(full, { ...full, jobsPerHour: 1, sentBack: 9 });
assert.equal(verdict({ number: "jobsPerHour" }, hurt), "hurt");
assert.equal(verdict({ number: "sentBack" }, hurt), "hurt");

const same = compare(full, { ...full });
assert.equal(verdict({ number: "jobsPerHour" }, same), "no change");

const flat = compare({ jobsPerHour: "not available" }, full);
assert.equal(verdict({ number: "jobsPerHour" }, flat), "not measurable");
assert.equal(verdict({ number: "noSuchMetric" }, cmp), "not measurable");
assert.equal(verdict(null, cmp), "not measurable");
assert.equal(verdict({}, cmp), "not measurable");

// metric.-prefixed and case-insensitive naming.
const mc = compare({ metric: { filledPct: 10 } }, { metric: { filledPct: 90 } });
assert.equal(verdict({ number: "metric.filledPct" }, mc), "helped");
assert.equal(verdict({ number: "Metric.FILLEDpct" }, mc), "helped");
assert.equal(verdict({ number: " filledPct " }, mc), "helped", "whitespace trimmed");
assert.equal(verdict({ metric: "avgDevins" }, compare({ metric: { avgDevins: 4 } }, { metric: { avgDevins: 1 } })), "hurt");

// Malformed input never throws.
for (const bad of [null, undefined, 42, "x", {}, { number: {} }, []]) {
  assert.doesNotThrow(() => verdict(bad, cmp));
  assert.doesNotThrow(() => compare(bad, bad));
}
assert.doesNotThrow(() => verdict({ number: "jobsPerHour" }, null));

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(scratch, { recursive: true, force: true });
console.log("constance-improvesteer.test.mjs: all assertions passed");
