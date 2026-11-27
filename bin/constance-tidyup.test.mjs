// The "no idle ending" tidy-up phase: isTidyItem spots the wrap-up checklist
// lines, phase() says work/tidy/done from items + jobs + queue, release()
// lends spare copy slots only once real work is done, and canStartNextGoal()
// opens the folder to the next queued goal once tidy-up needs no file edits.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Pure module, but keep the fake-HOME rule anyway.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tidyup-home-"));

const { isTidyItem, phase, release, canStartNextGoal } = await import("./constance-tidyup.mjs");

// --- isTidyItem -------------------------------------------------------------
for (const t of [
  "Run the final tests",
  "final test pass before wrapping up",
  "Run the full suite",
  "full test suite one more time",
  "Version bump and changelog",
  "bump the version",
  "Update the changelog",
  "Refresh README and docs",
  "Write the report",
  "tidy-up",
  "Tidy up loose ends",
]) assert.equal(isTidyItem(t), true, `tidy: ${t}`);

for (const t of [
  "Fix the report rendering bug",
  "Add pagination to the docs page",
  "Implement retry logic",
  "",
  null,
  undefined,
]) assert.equal(isTidyItem(t), false, `not tidy: ${t}`);

// --- phase ------------------------------------------------------------------
const job = (id, status, task = "work") => ({ id, status, task });
const task = (id, taskText, status = "pending") => ({ id, status, task: taskText });

// Nothing open anywhere -> done.
assert.equal(phase({}), "done");
assert.equal(phase({ items: [{ text: "x", done: true }], jobs: [job(1, "accepted")], queue: [] }), "done");
assert.equal(phase({ queue: [task(1, "old", "handed"), task(2, "old", "expired")] }), "done");

// Real work open -> work.
assert.equal(phase({ items: [{ text: "Fix the parser", done: false }] }), "work");
assert.equal(phase({ items: [{ text: "Fix the parser", done: false }, { text: "Run final tests", done: false }] }), "work");
assert.equal(phase({ jobs: [job(1, "running", "implement the fix")] }), "work");
assert.equal(phase({ queue: [task(1, "write the migration")] }), "work");
assert.equal(phase({ items: [{ text: "Run final tests", done: false }], jobs: [job(1, "running", "implement the fix")] }), "tidy",
  "items all tidy is enough on its own");

// Only tidy signals -> tidy.
assert.equal(phase({ items: [{ text: "Run final tests", done: false }, { text: "Update changelog", done: false }] }), "tidy");
assert.equal(phase({ jobs: [job(1, "running", "run the full suite"), job(2, "held", "write the report")] }), "tidy");
assert.equal(phase({ queue: [task(1, "version bump"), task(2, "update docs")] }), "tidy");
assert.equal(phase({ items: [{ text: "x", done: true }], jobs: [job(1, "finished", "final tests")] }), "tidy");

// Mixed open work -> work even when one side looks tidy.
assert.equal(phase({ jobs: [job(1, "running", "final tests"), job(2, "running", "implement feature")] }), "work");
assert.equal(phase({ queue: [task(1, "final tests"), task(2, "add endpoint")] }), "work");

// Stuck states still count as open.
assert.equal(phase({ jobs: [job(1, "conflict", "final tests")] }), "tidy");
assert.equal(phase({ jobs: [job(1, "sent back", "implement feature")] }), "work");

// --- release ----------------------------------------------------------------
assert.equal(release({ phase: "work", running: 2, max: 4 }), 0, "real work keeps every slot");
assert.equal(release({ phase: "tidy", running: 1, max: 4 }), 3, "tidy keeps only the slots its jobs run");
assert.equal(release({ phase: "tidy", running: 4, max: 4 }), 0);
assert.equal(release({ phase: "tidy", running: 0, max: 4 }), 4);
assert.equal(release({ phase: "done", running: 0, max: 4 }), 4);
assert.equal(release({ phase: "done", running: 0, max: 0 }), 0);
assert.equal(release({ phase: "bogus", running: 1, max: 4 }), 0);
assert.equal(release({ phase: "tidy", running: -2, max: 4 }), 4, "negative running clamps to 0");

// --- canStartNextGoal -------------------------------------------------------
// Work phase never opens the folder.
assert.equal(canStartNextGoal({ phase: "work", jobs: [] }), false);
// Done: nothing blocks.
assert.equal(canStartNextGoal({ phase: "done", jobs: [] }), true);
// Tidy with only read-only report jobs open: the next goal may start.
assert.equal(canStartNextGoal({
  phase: "tidy",
  jobs: [job(1, "running", "write the report"), job(2, "finished", "final tests")],
}), true);
// Tidy but a file-editing job is still open: blocked.
assert.equal(canStartNextGoal({
  phase: "tidy",
  jobs: [{ ...job(1, "running", "update changelog"), files: ["CHANGELOG.md"] }],
}), false);
// Finished/accepted jobs don't block; only open statuses do.
assert.equal(canStartNextGoal({
  phase: "tidy",
  jobs: [{ ...job(1, "accepted", "x"), files: ["a.js"] }, { ...job(2, "merged", "y"), files: ["b.js"] }],
}), true);
// An open job with an empty files list is read-only and never blocks.
assert.equal(canStartNextGoal({ phase: "tidy", jobs: [{ ...job(1, "running", "report"), files: [] }] }), true);
assert.equal(canStartNextGoal({ phase: "tidy", jobs: [{ ...job(1, "held", "report"), files: null }] }), true);

console.log("constance-tidyup: ok");
