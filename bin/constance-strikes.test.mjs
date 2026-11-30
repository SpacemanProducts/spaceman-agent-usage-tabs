import assert from "node:assert/strict";
import { EXPIRE_AFTER, cleanStreak, effectiveStrikes, noteClean, noteViolation } from "./constance-strikes.mjs";

assert.equal(EXPIRE_AFTER, 20);
assert.equal(effectiveStrikes(undefined), 0);
assert.equal(effectiveStrikes({ strikes: "x" }), 0);
assert.equal(effectiveStrikes({ strikes: 3, cleanStreak: 19 }), 3);
assert.equal(effectiveStrikes({ strikes: 3, cleanStreak: 20 }), 0);

// Seeding old strikes from the scorecard: only jobs after the last violation count.
const g = { strikes: 19, violations: [{ job: 5, at: 100 }, { job: 9, at: 500 }] };
const recent = Array.from({ length: 20 }, (_, i) => ({ job: 10 + i, at: 501 + i }));
assert.equal(cleanStreak(g, recent), 20);
assert.equal(effectiveStrikes(g, recent), 0, "20 clean jobs after the last strike expire existing strikes");
assert.equal(effectiveStrikes(g, recent.slice(1)), 19, "19 is not enough");
assert.equal(cleanStreak(g, [{ at: 400 }, { at: 600 }]), 1, "jobs before the last violation don't count");

// Live counting.
const h = { strikes: 2, violations: [{ at: 1 }] };
for (let i = 0; i < EXPIRE_AFTER - 1; i++) assert.equal(noteClean(h, []), false);
assert.equal(h.strikes, 2);
assert.equal(noteClean(h, []), true);
assert.equal(h.strikes, 0);
noteViolation(h); h.strikes = 1;
assert.equal(h.cleanStreak, 0);
assert.equal(effectiveStrikes(h, recent), 1, "a stored streak wins over the seed");
assert.equal(noteClean(null), false);
console.log("constance-strikes ok");
