import assert from "node:assert/strict";
import { conflicts, overlaps } from "./constance-jobs.mjs";

// A finished (unreviewed) job's files block a new job; once it is merged or
// sent back its files are free again. Held jobs keep their files reserved.
// Pure function: no store, no state dir.
const job = (id, status, files, dir = "/repo") => ({ id, status, dir, files });
const ids = (jobs) => conflicts(jobs, "/repo", ["bin/app.mjs"]).map((j) => j.id);

assert.deepEqual(ids([job(1, "finished", ["bin/app.mjs"])]), [1], "a finished job still holds its files until review");
assert.deepEqual(ids([job(2, "accepted", ["bin/app.mjs"])]), [], "a merged/accepted job's files are free");
assert.deepEqual(ids([job(3, "sent back", ["bin/app.mjs"])]), [], "a sent-back job's files are free");
assert.deepEqual(ids([job(4, "held", ["bin/app.mjs"])]), [4], "a held job keeps its files reserved");
assert.deepEqual(ids([job(8, "conflict", ["bin/app.mjs"])]), [8], "a conflict job's files block a new job on the same dir");

// Every status on its own: only held/running/waiting/finished/conflict block.
const STATUSES = ["waiting", "running", "finished", "accepted", "sent back", "stopped", "conflict", "failed", "held"];
const blocking = new Set(["waiting", "running", "finished", "conflict", "held"]);
for (const status of STATUSES) {
  const got = ids([job(9, status, ["bin/app.mjs"])]).length > 0;
  assert.equal(got, blocking.has(status), `${status} ${got ? "blocks" : "does not block"}`);
}

// A finished job in a different project does not block; non-overlapping files do not either.
assert.deepEqual(conflicts([job(5, "finished", ["bin/app.mjs"], "/other")], "/repo", ["bin/app.mjs"]), [], "other folders never conflict");
assert.deepEqual(conflicts([job(6, "finished", ["docs/readme.md"])], "/repo", ["bin/app.mjs"]), [], "non-overlapping files do not conflict");
assert.deepEqual(ids([job(7, "finished", ["bin/"])]), [7], "a folder listing blocks files inside it");
assert.ok(overlaps(["bin/"], ["bin/app.mjs"]).length > 0, "sanity: overlaps sees the folder");

// A new job asking for files that a finished job holds is refused; the same
// files are open once the finished job is accepted or sent back.
const heldJob = job(10, "finished", ["bin/app.mjs", "bin/util.mjs"]);
assert.deepEqual(ids([heldJob]).length, 1);
for (const status of ["accepted", "sent back"]) {
  assert.deepEqual(conflicts([{ ...heldJob, status }], "/repo", ["bin/app.mjs"]), [], `${status} frees the files`);
}

console.log("constance-jobs.finishedlock: tests passed");
