// Gate test for the tidy-up gate helpers: while tidy-up still needs file
// edits the folder stays closed to the next queued goal, and once the
// remaining tidy work needs none the gate opens. release() frees her copy
// slots to the sibling Constances in every phase as documented.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Prefer /var/tmp for the fake home; fall back to the OS tmpdir when it is
// read-only (e.g. this job's sandbox).
let tmpRoot;
try {
  tmpRoot = fs.mkdtempSync(path.join("/var/tmp", "tidyup-gate-"));
} catch {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tidyup-gate-"));
}
process.env.HOME = fs.mkdtempSync(path.join(tmpRoot, "home-"));
process.env.XDG_STATE_HOME = fs.mkdtempSync(path.join(tmpRoot, "state-"));

const { canStartNextGoal, phase, release } = await import("./constance-tidyup.mjs");

const tidyJob = (id, status, task, files = []) => ({ id, status, task, files });
const tidyReport = { id: 9, status: "running", task: "write the report", files: [] };

try {
  // --- canStartNextGoal -----------------------------------------------------
  // A tidy phase with an open tidy-up job that still edits files keeps the
  // gate shut: the next queued goal must not start in the same folder.
  const editing = {
    items: [{ text: "Update the changelog", done: false }],
    jobs: [tidyJob(1, "running", "update the changelog", ["CHANGELOG.md"]), tidyReport],
    queue: [],
  };
  assert.equal(phase(editing), "tidy", "precondition: only tidy work is open");
  assert.equal(canStartNextGoal({ phase: phase(editing), jobs: editing.jobs }), false,
    "tidy job holding files blocks the next goal");

  // Once the file-editing tidy job finishes, only the read-only report job
  // remains open: the gate opens even though tidy-up is not fully done.
  const reportOnly = {
    items: [{ text: "Write the report", done: false }],
    jobs: [{ id: 1, status: "accepted", task: "update the changelog", files: ["CHANGELOG.md"] }, tidyReport],
    queue: [],
  };
  assert.equal(phase(reportOnly), "tidy", "precondition: still tidy");
  assert.equal(canStartNextGoal({ phase: phase(reportOnly), jobs: reportOnly.jobs }), true,
    "no open job holds files, so the next goal may start");

  // A work phase never opens the gate, file edits or not.
  assert.equal(canStartNextGoal({
    phase: "work",
    jobs: [tidyJob(1, "running", "write the report", [])],
  }), false, "work phase always blocks");

  // Everything closed: done phase, no jobs -> open.
  assert.equal(canStartNextGoal({ phase: "done", jobs: [] }), true);

  // --- release --------------------------------------------------------------
  // "work" lends nothing; "tidy" lends max minus the slots tidy jobs still
  // occupy (the slots go to the sibling Constances); "done" lends everything.
  assert.equal(release({ phase: "work", running: 1, max: 4 }), 0,
    "real work keeps every copy slot");
  assert.equal(release({ phase: "tidy", running: 1, max: 4 }), 3,
    "tidy phase frees the slots its jobs do not occupy");
  assert.equal(release({ phase: "tidy", running: 2, max: 4 }), 2);
  assert.equal(release({ phase: "tidy", running: 4, max: 4 }), 0,
    "no free slots when every slot is occupied");
  assert.equal(release({ phase: "done", running: 0, max: 4 }), 4,
    "done frees every slot");

  console.log("constance-tidyup.gate: ok");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
