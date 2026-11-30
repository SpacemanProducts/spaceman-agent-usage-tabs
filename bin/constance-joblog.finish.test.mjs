// finishRecord + readLog fold (item 10): a job's finish line fills the launch record.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jobRecord, appendRecord, finishRecord, readLog, exportLog } from "./constance-joblog.mjs";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "joblog-finish-"));
const stateDir = path.join(dir, "state");

appendRecord(stateDir, jobRecord({ id: 7, agent: "devin", status: "running" }, { cmd: ["bwrap", "devin"], sandboxLevel: "strict", model: "swe-2-1" }));
appendRecord(stateDir, jobRecord({ id: 8, agent: "codex", status: "running" }, { cmd: ["codex"], sandboxLevel: "strict", model: null }));
// string id still matches the numeric launch id; launch fields can't be overwritten
finishRecord(stateDir, { jobId: "7", status: "finished", filesTouched: ["a.mjs", "dir/token=sk-abcdefabcdefabcdefabcdef"], finishedAt: 123, review: "accept", model: "other" });
finishRecord(stateDir, { id: 99, status: "failed" });            // orphan: kept as its own record
finishRecord(stateDir, { jobId: 8, status: "", filesTouched: [] }); // empty values fill nothing

const { records, skipped } = readLog(stateDir);
assert.equal(skipped, 0);
const r7 = records.find((r) => r.id === 7);
assert.equal(r7.status, "finished");
assert.equal(r7.finishedAt, 123);
assert.equal(r7.review, "accept");
assert.equal(r7.model, "swe-2-1");
assert.deepEqual(r7.command, ["bwrap", "devin"]);
assert.equal(r7.filesTouched[0], "a.mjs");
assert.doesNotMatch(r7.filesTouched[1], /sk-abcdef/);
const r8 = records.find((r) => r.id === 8);
assert.equal(r8.status, "running");
assert.ok(records.some((r) => r.kind === "finish" && r.jobId === 99), "orphan finish kept");
assert.equal(records.filter((r) => r.id === 7).length, 1, "finish folded, not duplicated");

// cap at 200 files
finishRecord(stateDir, { jobId: 8, filesTouched: Array.from({ length: 250 }, (_, i) => `f${i}`) });
assert.equal(readLog(stateDir).records.find((r) => r.id === 8).filesTouched.length, 200);

// finishRecord never throws on junk
finishRecord(stateDir); finishRecord(stateDir, { jobId: 1, filesTouched: "nope", finishedAt: "x" });
assert.ok(exportLog(stateDir, { format: "jsonl" }) !== undefined);
fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-joblog.finish: tests passed");
