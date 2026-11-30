// The driver's crash sentence on the board's Now line: crashNote/nowWithCrash
// in constance-board.mjs wrap constance-drivercrash.mjs's crashLine. A missing
// log or a crash over an hour old says nothing; the restart-budget cap always
// shows its "stays stopped" sentence. Runs against a mktemp state dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nowWithCrash, crashNote } from "./constance-board.mjs";
import { recordCrash } from "./constance-drivercrash.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-board-crash-"));
const NOW = "Free. Give her a goal.";
const at = Date.now();

// No crash file at all: the Now line is unchanged.
assert.equal(crashNote(dir), "");
assert.equal(nowWithCrash(NOW, dir), NOW);

// One recent crash: the calm "restarted" sentence is prepended as one line.
recordCrash(dir, { pid: 11, code: 1, now: at - 60e3 });
const restarted = nowWithCrash(NOW, dir);
assert.match(restarted, /^Constance's driver restarted after a crash at \d{2}:\d{2}\. /);
assert.ok(restarted.endsWith(NOW));
assert.ok(!restarted.includes("\n"), "one calm line, no card");

// Three crashes inside the restart window: the capped "stays stopped" sentence.
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "constance-board-crash2-"));
for (const ago of [9 * 60e3, 5 * 60e3, 60e3]) recordCrash(dir2, { pid: 12, signal: "SIGSEGV", now: at - ago });
const stopped = nowWithCrash(NOW, dir2);
assert.match(stopped, /^Constance's driver crashed 3 times in 10 minutes; she stays stopped until you start her again\. /);
assert.ok(stopped.endsWith(NOW));

// A crash older than an hour: nothing to say, the Now line is unchanged.
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "constance-board-crash3-"));
recordCrash(dir3, { pid: 13, code: 1, now: at - 2 * 3600e3 });
assert.equal(crashNote(dir3), "");
assert.equal(nowWithCrash(NOW, dir3), NOW);

for (const d of [dir, dir2, dir3]) fs.rmSync(d, { recursive: true, force: true });
console.log("constance-board.crash: ok");
