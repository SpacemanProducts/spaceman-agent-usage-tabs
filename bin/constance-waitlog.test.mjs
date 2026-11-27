// Constance's wait log: waitReasons explains each queued task's wait with one
// of four reason kinds; ready tasks claim their files and spend their slot so
// later tasks see them taken; runningFiles accepts Map/object/array shapes.
// note() reports a reason only when it is new or changed, drops tasks no
// longer waiting, and survives a missing or corrupt waitlog.json.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { waitReasons, note } from "./constance-waitlog.mjs";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-waitlog-home-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-waitlog-"));
const reasonsOf = (tasks, opts) => waitReasons(tasks, opts).map((r) => `${r.taskId}:${r.reason}`);

// Every reason kind.
assert.deepEqual(
  reasonsOf(
    [
      { id: 1, files: ["a.js"], blockedBy: 7 },
      { id: 2, files: ["b.js"] },
      { id: 3, files: [], agent: "grok" },
    ],
    { runningFiles: { "b.js": 5 }, freeSlots: 0, agentsAvailable: { grok: false } },
  ),
  [
    "1:blocked by task 7",
    "2:file clash with job 5",
    "3:agent grok unavailable",
  ],
);
// "no free slot" by a spent numeric pool, and by per-agent slots at zero.
assert.deepEqual(
  reasonsOf([{ id: 1, files: [] }, { id: 2, files: [] }], { freeSlots: 1 }),
  ["2:no free slot"],
  "first ready task spends the one free slot",
);
assert.deepEqual(
  reasonsOf([{ id: 9, files: [], agent: "grok" }], { agentsAvailable: { grok: 1 } }),
  [],
  "one grok slot is enough for one task",
);
assert.deepEqual(
  reasonsOf([{ id: 9, files: [], agent: "grok" }, { id: 10, files: [], agent: "grok" }], { agentsAvailable: { grok: 1 } }),
  ["10:no free slot"],
);

// runningFiles as a Map and as an array of jobs give the same clash.
const tasks = [{ id: 4, files: ["x.js", "y.js"] }];
assert.deepEqual(reasonsOf(tasks, { runningFiles: new Map([["y.js", 11]]) }), ["4:file clash with job 11"]);
assert.deepEqual(
  reasonsOf(tasks, { runningFiles: [{ id: 11, files: ["y.js"] }] }),
  ["4:file clash with job 11"],
);

// Ready tasks claim files and slots for later tasks, oldest-first.
assert.deepEqual(
  reasonsOf(
    [
      { id: 20, files: ["f1.js"], agent: "grok" },
      { id: 21, files: ["f1.js"] },
      { id: 22, files: ["f2.js"], agent: "grok" },
      { id: 23, files: [], agent: "grok" },
    ],
    { agentsAvailable: { grok: 1 } },
  ),
  ["21:blocked by task 20", "22:no free slot", "23:no free slot"],
  "task 20 claims f1.js and grok's only slot",
);
// blockedBy/waitsOn both name a blocker; a non-object entry is skipped.
assert.deepEqual(
  reasonsOf([null, "junk", { id: 30, waitsOn: 3 }, { id: 31, files: [] }], { freeSlots: 5 }),
  ["30:blocked by task 3"],
);

// note(): first call reports everything; repeats report nothing; a changed
// reason reports only that task; a task no longer waiting is dropped.
const stateDir = path.join(dir, "state");
const first = note(stateDir, [
  { taskId: "a", reason: "no free slot" },
  { taskId: "b", reason: "file clash with job 2" },
]);
assert.deepEqual(first, [
  { taskId: "a", reason: "no free slot" },
  { taskId: "b", reason: "file clash with job 2" },
]);
assert.deepEqual(note(stateDir, [{ taskId: "a", reason: "no free slot" }, { taskId: "b", reason: "file clash with job 2" }]), []);
assert.deepEqual(
  note(stateDir, [{ taskId: "a", reason: "agent grok unavailable" }, { taskId: "b", reason: "file clash with job 2" }]),
  [{ taskId: "a", reason: "agent grok unavailable" }],
);
assert.deepEqual(note(stateDir, [{ taskId: "a", reason: "agent grok unavailable" }]), [], "unchanged again");
assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, "waitlog.json"), "utf8")), { a: "agent grok unavailable" }, "b dropped from state");
assert.deepEqual(note(stateDir, []), [], "empty list reports nothing");

// Missing state file reports everything once; a corrupt one is treated the same.
const fresh = path.join(dir, "fresh");
assert.deepEqual(note(fresh, [{ taskId: "c", reason: "x" }]), [{ taskId: "c", reason: "x" }]);
const corrupt = path.join(dir, "corrupt");
fs.mkdirSync(corrupt, { recursive: true });
fs.writeFileSync(path.join(corrupt, "waitlog.json"), "{not json!!");
assert.deepEqual(note(corrupt, [{ taskId: "c", reason: "x" }]), [{ taskId: "c", reason: "x" }]);
assert.deepEqual(note(corrupt, [{ taskId: "c", reason: "x" }]), []);

fs.rmSync(process.env.HOME, { recursive: true, force: true });
fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-waitlog: tests passed");
