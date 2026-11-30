import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordCrash, readCrashes, shouldRestart, crashLine, MAX_LINES, ERROR_CAP } from "./constance-drivercrash.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-drivercrash-"));
const file = path.join(dir, "driver-crashes.jsonl");
const now = Date.UTC(2026, 10, 30, 12, 0, 0);

// Missing file: nothing recorded.
assert.deepEqual(readCrashes(dir, 60e3, now), []);
assert.equal(shouldRestart(dir, { now }), true);
assert.equal(crashLine(dir, { now }), "");

// One crash is recorded as one JSON line with the expected fields.
const e1 = recordCrash(dir, { pid: 123, code: 1, signal: null, error: "boom", now });
assert.equal(e1.at, now);
const lines = fs.readFileSync(file, "utf8").trim().split("\n");
assert.equal(lines.length, 1);
assert.deepEqual(JSON.parse(lines[0]), { at: now, pid: 123, code: 1, signal: null, error: "boom" });

// A second crash appends; fields absent stay null/"".
recordCrash(dir, { pid: 124, code: null, signal: "SIGKILL", error: undefined, now: now + 1000 });
assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 2);

// Error text is capped at 4000 chars.
recordCrash(dir, { pid: 125, code: 2, signal: null, error: "x".repeat(9000), now: now + 2000 });
const last = JSON.parse(fs.readFileSync(file, "utf8").trim().split("\n").at(-1));
assert.equal(last.error.length, ERROR_CAP);

// readCrashes returns only entries inside the window, oldest first.
assert.equal(readCrashes(dir, 1500, now + 2500).length, 2, "the first crash is outside a 1.5s window");
assert.equal(readCrashes(dir, 60e3, now + 2500).length, 3);

// Malformed lines are skipped, never fatal.
fs.appendFileSync(file, "{not json\n\"half\n[1,2]\n");
assert.equal(readCrashes(dir, 60e3, now + 2500).length, 3);
assert.equal(readCrashes(dir, 0, now + 2500).length, 0, "window 0 keeps nothing (at <= now boundary aside)");

// shouldRestart: false once max crashes fall inside the window.
assert.equal(shouldRestart(dir, { max: 3, windowMs: 60e3, now: now + 2500 }), false);
assert.equal(shouldRestart(dir, { max: 4, windowMs: 60e3, now: now + 2500 }), true);
assert.equal(shouldRestart(dir, { max: 3, windowMs: 60e3, now: now + 120e3 }), true, "old crashes age out of the window");

// crashLine: restart-allowed sentence names the last crash's HH:MM.
const line = crashLine(dir, { now: now + 2500, max: 10 });
assert.match(line, /^Constance's driver restarted after a crash at \d{2}:\d{2}\.$/);
// crashLine: capped sentence once the budget is spent.
const capped = crashLine(dir, { now: now + 2500, max: 3 });
assert.match(capped, /^Constance's driver crashed 3 times in 10 minutes; she stays stopped until you start her again\.$/);
assert.equal(crashLine(dir, { now: now + 2500, max: 3, windowMs: 30e3 }),
  "Constance's driver crashed 3 times in 1 minute; she stays stopped until you start her again.");

// The file is kept to the last MAX_LINES entries.
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "constance-drivercrash2-"));
for (let i = 0; i < MAX_LINES + 10; i++) recordCrash(dir2, { pid: i, now: now + i });
assert.equal(fs.readFileSync(path.join(dir2, "driver-crashes.jsonl"), "utf8").trim().split("\n").length, MAX_LINES);
assert.equal(readCrashes(dir2, 1000 * 60 * 60, now + MAX_LINES + 20).length, MAX_LINES);
// No temp files left behind by the atomic writes.
assert.deepEqual(fs.readdirSync(dir2).filter((n) => n.includes(".tmp")), []);

fs.rmSync(dir, { recursive: true });
fs.rmSync(dir2, { recursive: true });
console.log("constance-drivercrash: tests passed");
