// Tests for bin/constance-clihelp.mjs: flagNotesFor(agentId, text) picks only
// the '=== ' sections whose command's first word is the agent's CLI (antigravity
// is 'agy', cursor is 'cursor-agent'/'cursor'), in file order, skipping
// --version sections; past 25 lines it keeps headings plus option lines, each
// cut to 100 chars, capped at 25 lines. readCliHelp(dir) reads
// <dir>/.constance/cli-help.txt and returns '' when it is missing.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-clihelp-"));

const { flagNotesFor, readCliHelp } = await import("./constance-clihelp.mjs");

// (a) picks only sections whose command's first word is the agent's CLI.
const text = [
  "preamble before any heading",
  "=== devin --help",
  "Usage: devin [options]",
  "=== claude --help",
  "Usage: claude [options]",
  "-r, --resume",
  "=== agy --help",
  "Usage: agy [options]",
  "=== cursor-agent --help",
  "Usage: cursor-agent [options]",
  "-p, --print",
  "=== cursor --help",
  "Usage: cursor [options]",
  "=== devin --version",
  "devin 1.2.3",
  "=== agy extra --help",
  "Usage: agy extra [options]",
].join("\n");

const devin = flagNotesFor("devin", text);
assert.equal(
  devin,
  "=== devin --help\nUsage: devin [options]",
  "devin gets only its non-version section",
);

const agy = flagNotesFor("antigravity", text);
assert.equal(
  agy,
  "=== agy --help\nUsage: agy [options]\n=== agy extra --help\nUsage: agy extra [options]",
  "antigravity matches 'agy' first words, in file order",
);

const cursor = flagNotesFor("cursor", text);
assert.equal(
  cursor,
  "=== cursor-agent --help\nUsage: cursor-agent [options]\n-p, --print\n=== cursor --help\nUsage: cursor [options]",
  "cursor matches both cursor-agent and cursor, in file order",
);

// (b) --version sections are skipped even when the first word matches.
assert.equal(flagNotesFor("devin", "=== devin --version\n1.0.0"), "");

// (c) a long section (>25 lines) is cut to headings plus option lines.
const longBody = [
  "=== devin --help",
  ...Array.from({ length: 10 }, (_, i) => `prose line ${i}`),
  ...Array.from({ length: 30 }, (_, i) => `-${i} option line ${i}`),
].join("\n");
const longNotes = flagNotesFor("devin", longBody);
const longLines = longNotes.split("\n");
assert.ok(longLines.length <= 25, `expected <=25 lines, got ${longLines.length}`);
assert.equal(longLines[0], "=== devin --help", "the heading is kept");
assert.ok(!longLines.some((l) => l.startsWith("prose")), "prose lines are dropped");
assert.ok(longLines.every((l, i) => i === 0 || l.trimStart().startsWith("-")), "only option lines after the heading");
assert.ok(longLines.length > 1, "option lines survive the trim");

// Option lines are each cut to 100 chars (only in the trimmed path).
const huge = `-x ${"a".repeat(200)}`;
const cutBody = ["=== devin --help", ...Array.from({ length: 30 }, () => huge)];
const cut = flagNotesFor("devin", cutBody.join("\n"));
assert.ok(cut.length > 0);
for (const line of cut.split("\n").slice(1)) assert.ok(line.length <= 100, `line too long: ${line.length}`);

// (d) returns '' for no match, empty text, non-string text, missing agentId; never throws.
assert.equal(flagNotesFor("devin", "=== claude --help\n-x"), "");
assert.equal(flagNotesFor("devin", ""), "");
assert.equal(flagNotesFor("devin", null), "");
assert.equal(flagNotesFor("devin", 42), "");
assert.equal(flagNotesFor("devin", {}), "");
assert.equal(flagNotesFor("", text), "");
assert.equal(flagNotesFor(undefined, text), "");
assert.equal(flagNotesFor(null, text), "");
assert.doesNotThrow(() => flagNotesFor("devin", undefined));
assert.doesNotThrow(() => flagNotesFor(null, null));
assert.equal(flagNotesFor("no-such-agent", text), "");

// readCliHelp(dir): reads <dir>/.constance/cli-help.txt, '' when missing.
assert.equal(readCliHelp(dir), "", "missing file returns ''");
const sub = path.join(dir, "proj");
fs.mkdirSync(path.join(sub, ".constance"), { recursive: true });
assert.equal(readCliHelp(sub), "", "missing .constance dir returns ''");
fs.writeFileSync(path.join(sub, ".constance", "cli-help.txt"), "=== devin --help\nUsage: devin\n");
assert.equal(readCliHelp(sub), "=== devin --help\nUsage: devin\n", "reads the file");

fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-clihelp: tests passed");
