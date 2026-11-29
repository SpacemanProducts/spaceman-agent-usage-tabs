// The job log: records carry the launch argv with the prompt swapped for a
// size marker and token-shaped strings redacted, env never lands in a record,
// bad log lines are counted and skipped, and export renders jsonl or csv.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jobRecord, appendRecord, readLog, exportLog, redactTokens, JOB_LOG_FILE } from "./constance-joblog.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "joblog-"));
const stateDir = path.join(dir, "state");

// --- jobRecord: prompt masking and redaction -------------------------------

const prompt = "Please refactor the parser and add tests for every edge case.";
const rec = jobRecord(
  { id: "j1", agent: "devin", prompt, status: "finished", startedAt: 1000, finishedAt: 2000 },
  { cmd: ["devin", "run", prompt, "--model", "swe-2"], cwd: "/work/tree", env: { API_KEY: "sk-shouldneverappear123456" }, model: "swe-2-flash-medium" },
);
assert.equal(rec.command[2], `<prompt: ${prompt.length} chars>`);
assert.ok(!JSON.stringify(rec).includes(prompt), "prompt text must never appear in the record");
assert.ok(!JSON.stringify(rec).includes("shouldneverappear"), "env must never appear in the record");
assert.ok(!("env" in rec), "record has no env field");
assert.equal(rec.model, "swe-2-flash-medium");
assert.equal(rec.sandboxLevel, "strict", "sandboxLevel defaults to strict");
assert.equal(rec.cwd, "/work/tree");

// A long argv element with no job.prompt is prompt-like text: masked by size.
const longArg = "x".repeat(500);
const recLong = jobRecord({ id: "j2", agent: "grok" }, ["grok", "-p", longArg]);
assert.equal(recLong.command[2], "<text: 500 chars>");
assert.ok(!JSON.stringify(recLong).includes(longArg));

// Redaction inside ordinary argv elements.
const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const recRed = jobRecord({ id: "j3", agent: "codex" }, [
  "codex", `--key=sk-abcdefghijklmnopqrstuvwxyz123456`, "ghp_abcdefghijklmnopqrstuvwx1234",
  jwt, "--api-key=hunter2secret", "--token", "tokvalue123", "token: abcdef123456",
]);
const joined = recRed.command.join(" ");
for (const secret of ["sk-abcdefghijklmnopqrstuvwxyz123456", "ghp_abcdefghijklmnopqrstuvwx1234", jwt, "hunter2secret", "tokvalue123", "abcdef123456"]) {
  assert.ok(!joined.includes(secret), `secret leaked: ${secret.slice(0, 12)}`);
}
assert.ok(joined.includes("<redacted>"));
assert.equal(recRed.command[1], "--key=<redacted>", "the flag name stays visible");
assert.equal(recRed.command[4], "--api-key=<redacted>");
assert.equal(recRed.command[5], "--token");
assert.equal(recRed.command[6], "<redacted>", "the element after --token is masked whole");
assert.match(recRed.command[7], /^token:\s*<redacted>$/);

// redactTokens keep-groups behavior on a bare string.
assert.equal(redactTokens("password: hunter2"), "password: <redacted>");
assert.equal(redactTokens("no secrets here"), "no secrets here");

// Model/sandbox defaults and launch overrides.
const bare = jobRecord({ id: "j4", agent: "cursor" }, ["cursor", "agent"]);
assert.equal(bare.model, "unknown", "model is unknown when neither job nor launch carries it");
assert.equal(bare.sandboxLevel, "strict");
assert.deepEqual(bare.command, ["cursor", "agent"], "a bare argv array is accepted");
const launched = jobRecord({ id: "j5" }, { cmd: ["x"], sandboxLevel: "permissive", model: "m1" });
assert.equal(launched.sandboxLevel, "permissive", "launch.sandboxLevel is kept");
assert.equal(launched.model, "m1");
assert.equal(jobRecord({ id: "j6", model: "jobmodel" }, { model: "launchmodel" }).model, "jobmodel", "job.model wins over launch.model");

// cwd fallback: launch.cwd, then job.worktree, then job.dir, then null.
assert.equal(jobRecord({}, { cwd: "/a", cmd: [] }).cwd, "/a");
assert.equal(jobRecord({ worktree: "/wt", dir: "/d" }, { cmd: [] }).cwd, "/wt");
assert.equal(jobRecord({ dir: "/d" }, { cmd: [] }).cwd, "/d");
assert.equal(jobRecord({}, { cmd: [] }).cwd, null);

// --- appendRecord ----------------------------------------------------------

const missing = path.join(dir, "no-such-dir", "deeper");
assert.equal(appendRecord(missing, { id: "a", agent: "devin" }), null);
assert.ok(fs.existsSync(path.join(missing, JOB_LOG_FILE)), "appendRecord creates the state dir");
assert.equal(readLog(missing).records.length, 1);

const fileAsDir = path.join(dir, "a-file");
fs.writeFileSync(fileAsDir, "not a dir");
const err = appendRecord(fileAsDir, { id: "b" });
assert.equal(typeof err, "string", "appendRecord returns an error string, never throws");
assert.ok(err.length > 0);

// --- readLog: bad lines are skipped and counted ----------------------------

const logDir = path.join(dir, "log");
fs.mkdirSync(logDir, { recursive: true });
fs.writeFileSync(path.join(logDir, JOB_LOG_FILE), [
  JSON.stringify({ id: "ok1", startedAt: 100 }),
  "this is not json",
  JSON.stringify([1, 2, 3]),
  "42",
  "",
  JSON.stringify({ id: "ok2", startedAt: 300 }),
].join("\n"));
const { records, skipped } = readLog(logDir);
assert.equal(records.length, 2);
assert.equal(skipped, 3, "garbage, a JSON array and a bare number are all skipped");
assert.deepEqual(records.map((r) => r.id), ["ok1", "ok2"]);
assert.deepEqual(readLog(path.join(dir, "empty")).records, [], "a missing file is an empty log");

// --- exportLog -------------------------------------------------------------

// Seed a log with quoting edge cases: a quote in a field and an array field.
const expDir = path.join(dir, "exp");
fs.mkdirSync(expDir, { recursive: true });
const seed = [
  { id: "e1", agent: "devin", model: "m", sandboxLevel: "strict", command: ["a", "b"], cwd: "/w", filesAllowed: ["src/a.js", "src/b.js"], filesTouched: [], startedAt: 1000, finishedAt: 2000, status: "accepted", review: 'say "hi"' },
  { id: "e2", agent: "grok", startedAt: 5000 },
  { id: "e3", agent: "noStart" }, // no startedAt: dropped whenever `since` is given
];
for (const r of seed) appendRecord(expDir, r);

const jsonl = exportLog(expDir, { format: "jsonl" });
assert.equal(jsonl.trim().split("\n").length, 3);
assert.deepEqual(jsonl.trim().split("\n").map((l) => JSON.parse(l).id), ["e1", "e2", "e3"]);
assert.equal(exportLog(expDir, { format: "jsonl", since: 999999 }), "", "a bound past everything exports nothing");

// since: ms number, Date, and ISO string all keep e2 (5000) and drop e1 (1000).
for (const since of [2000, new Date(2000), "1970-01-01T00:00:02.000Z"]) {
  const ids = exportLog(expDir, { format: "jsonl", since }).trim().split("\n").map((l) => JSON.parse(l).id);
  assert.deepEqual(ids, ["e2"], `since ${since} keeps only records at/after the bound and drops startedAt-less records`);
}
// The bound is inclusive: startedAt === bound is kept.
assert.deepEqual(exportLog(expDir, { format: "jsonl", since: 5000 }).trim().split("\n").map((l) => JSON.parse(l).id), ["e2"]);
// An unparseable since means no bound.
assert.equal(exportLog(expDir, { format: "jsonl", since: "not a date" }).trim().split("\n").length, 3);

const csv = exportLog(expDir, { format: "csv" });
const lines = csv.trimEnd().split("\n");
assert.equal(lines.length, 4, "header + one row per record");
const header = lines[0].split(",");
assert.equal(header.length, 12);
assert.ok(header.every((c) => /^".*"$/.test(c)), "every header cell is quoted");
assert.equal(header[0], '"id"');
assert.equal(header[11], '"review"');
// Every field of every row is quoted; embedded quotes are doubled; arrays are JSON-encoded.
for (const line of lines.slice(1)) {
  const cells = line.match(/"(?:[^"]|"")*"/g) || [];
  assert.equal(cells.length, 12, `row has 12 quoted cells: ${line}`);
}
const e1row = lines[1];
assert.ok(e1row.includes('"[""src/a.js"",""src/b.js""]"'), "array field is JSON-encoded inside one quoted cell");
assert.ok(e1row.includes('"say ""hi"""'), "embedded quotes are doubled");
assert.ok(e1row.includes('"[""a"",""b""]"'), "command array is JSON-encoded");
assert.ok(lines[2].includes('""'), "null fields render as an empty quoted cell");

fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-joblog: tests passed");
