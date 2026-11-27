// Tests for constance-autoland.mjs: the land gate, the landing plan's shape
// and lock boundaries, the every-10-landings full-suite counter and the
// goal-end rule. Everything is pure functions, so no HOME is touched at all —
// a fake one is set anyway per the suite's convention.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-autoland-home-"));

const {
  autoLandEnabled, landDecision, planLanding, landingCounter, fullSuiteAtGoalEnd, FULL_SUITE_EVERY,
} = await import("./constance-autoland.mjs");

// autoLandEnabled: on by default, off only on an explicit false.
assert.equal(autoLandEnabled({}), true);
assert.equal(autoLandEnabled(), true);
assert.equal(autoLandEnabled({ constanceAutoLand: true }), true);
assert.equal(autoLandEnabled({ constanceAutoLand: false }), false);
assert.equal(autoLandEnabled({ constanceAutoLand: 0 }), true, "only `false` disables");

// landDecision: every gate, in order.
const good = { guardClean: true, diffInsideFiles: true, affected: { ran: 3, passed: 3, failed: [] }, enabled: true };
assert.deepEqual(landDecision(good), { land: true });

assert.equal(landDecision({ ...good, enabled: false }).land, false);
assert.equal(landDecision({ ...good, enabled: false }).reason, "auto-land is off");
assert.equal(landDecision({ ...good, guardClean: false }).reason, "guard check failed");
assert.equal(landDecision({ ...good, diffInsideFiles: false }).reason, "diff reaches outside the job's allowed files");
assert.equal(landDecision({ ...good, affected: { ran: 0, passed: 0, failed: [] } }).reason, "no affected tests ran");
assert.equal(landDecision({ ...good, affected: { ran: 3, passed: 2, failed: [] } }).reason, "only 2 of 3 affected tests passed");

// A failing test refuses the landing and the log names the test plus the
// last 20 lines of its output — and only the last 20.
const tail = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
const no = landDecision({
  ...good,
  affected: { ran: 4, passed: 3, failed: [{ test: "bin/foo.test.mjs", tail }, { test: "bin/bar.test.mjs", tail: "boom" }] },
});
assert.equal(no.land, false);
assert.match(no.reason, /bin\/foo\.test\.mjs/);
assert.match(no.reason, /bin\/bar\.test\.mjs/);
const logLines = no.log.split("\n");
assert.ok(logLines.includes("bin/foo.test.mjs"));
assert.ok(logLines.includes("bin/bar.test.mjs"));
assert.ok(logLines.includes("line 30"), "keeps the last line");
assert.ok(!logLines.includes("line 10"), "drops everything but the last 20 lines");
assert.ok(logLines.includes("boom"));

// landDecision defaults: a missing `affected` means no tests ran, not a crash.
assert.equal(landDecision({ guardClean: true, diffInsideFiles: true }).reason, "no affected tests ran");

// planLanding: tests first outside the lock, then one locked rebase+merge;
// the moved-rebase retest is declared outside the lock and the merge retries once.
const plan = planLanding({ tests: ["node bin/x.test.mjs"], worktree: "/w", branch: "b" });
assert.equal(plan.length, 2);
assert.deepEqual(plan[0], { name: "affected-tests", kind: "test", tests: ["node bin/x.test.mjs"], lock: false, sandbox: "suite" });
assert.equal(plan[1].kind, "landing");
assert.equal(plan[1].lock, true);
assert.equal(plan[1].noFf, true);
assert.equal(plan[1].retryOnce, true);
assert.equal(plan[1].onRebaseMoved.lock, false, "retest runs outside the merge lock");
assert.deepEqual(plan[1].onRebaseMoved.tests, ["node bin/x.test.mjs"]);
assert.equal(plan[1].onRebaseMoved.sandbox, "suite");
assert.deepEqual(planLanding({}).map((s) => s.name), ["affected-tests", "rebase-and-merge"], "empty job still plans, tests empty");
assert.deepEqual(planLanding({ affectedTests: ["t"] })[0].tests, ["t"], "affectedTests is accepted too");

// landingCounter: counts only real landings; full suite every FULL_SUITE_EVERY.
let c = landingCounter(undefined, false);
assert.deepEqual(c.state, { landed: 0 });
assert.equal(c.runFullSuite, false);
c = landingCounter(c.state, true);
assert.equal(c.state.landed, 1);
assert.equal(c.runFullSuite, false);
for (let i = 2; i <= FULL_SUITE_EVERY; i++) c = landingCounter(c.state, true);
assert.equal(c.state.landed, FULL_SUITE_EVERY);
assert.equal(c.runFullSuite, true, "the 10th landing asks for the full suite");
c = landingCounter(c.state, true);
assert.equal(c.state.landed, FULL_SUITE_EVERY + 1);
assert.equal(c.runFullSuite, false);
for (let i = FULL_SUITE_EVERY + 2; i <= 2 * FULL_SUITE_EVERY; i++) c = landingCounter(c.state, true);
assert.equal(c.runFullSuite, true, "and again at 20");
// A non-landing call never triggers it and never loses the count.
const keep = landingCounter(c.state, false);
assert.equal(keep.state.landed, 2 * FULL_SUITE_EVERY);
assert.equal(keep.runFullSuite, false);
// Other state fields the caller keeps survive the update.
const mixed = landingCounter({ landed: 9, note: "x" }, true);
assert.deepEqual(mixed.state, { landed: 10, note: "x" });
assert.equal(mixed.runFullSuite, true);

// fullSuiteAtGoalEnd: always true — the suite runs once per goal end.
assert.equal(fullSuiteAtGoalEnd(), true);
assert.equal(FULL_SUITE_EVERY, 10);

console.log("constance-autoland.test.mjs: all assertions passed");
