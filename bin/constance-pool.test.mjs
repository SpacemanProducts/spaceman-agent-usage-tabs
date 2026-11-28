// Tests for bin/constance-pool.mjs: nextInstance ordering, planningAllowed
// thresholds and the PLANNING_STOP/POOL_FILE constants. (The acquire/release/
// memoryOk slot machinery was removed; copy-slot counting is covered by
// constance-handouts.siblings.test.mjs via copySlotsEverywhere/claimCopy.)
import assert from "node:assert/strict";
import { nextInstance, planningAllowed, PLANNING_STOP, POOL_FILE } from "./constance-pool.mjs";

assert.equal(POOL_FILE, "devin-pool.json");

// ---- nextInstance -----------------------------------------------------------

assert.equal(nextInstance([]), null, "nobody ready -> null");
assert.equal(nextInstance([{ instance: "A", ready: 0, running: 0 }]), null, "no ready work -> null");
assert.equal(nextInstance(null), null);
assert.equal(nextInstance([{ instance: "A", ready: 2, running: 5 }]), "A", "only ready instance wins");
// Fewest running first among the ready.
assert.equal(nextInstance([
  { instance: "A", ready: 1, running: 3 },
  { instance: "B", ready: 1, running: 1 },
  { instance: "C", ready: 1, running: 2 },
]), "B");
// Ties go A, then B, then C — regardless of input order.
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 0 },
  { instance: "A", ready: 1, running: 0 },
]), "A");
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 0 },
]), "B");
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 5 },
]), "C", "running count beats letter order");
assert.equal(nextInstance([{ instance: "A", ready: 1 }, { instance: "B", ready: 1 }]), "A", "missing running counts as 0");
assert.equal(nextInstance([{ instance: "Z", ready: 1, running: 0 }, { instance: "A", ready: 1, running: 0 }]), "A", "known letters before unknown");

// ---- planningAllowed ----------------------------------------------------------

assert.deepEqual(PLANNING_STOP, { A: 90, B: 75, C: 80 });
assert.equal(planningAllowed("A", 89), true);
assert.equal(planningAllowed("A", 90), false, "A keeps the 90% pause");
assert.equal(planningAllowed("A", 100), false);
assert.equal(planningAllowed("B", 74), true);
assert.equal(planningAllowed("B", 75), false, "B stops planning first");
assert.equal(planningAllowed("B", 90), false);
assert.equal(planningAllowed("C", 79), true);
assert.equal(planningAllowed("C", 80), false);
assert.equal(planningAllowed("C", 74), true, "C outlasts B");
assert.equal(planningAllowed("Z", 89), true, "unknown instance gets A's line");
assert.equal(planningAllowed("Z", 95), false);
assert.equal(planningAllowed("A", NaN), true, "no reading -> allowed");
assert.equal(planningAllowed("A", undefined), true);

console.log("constance-pool: ok");
