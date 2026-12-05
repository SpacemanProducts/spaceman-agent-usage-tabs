// bin/constance-failstreak.test.mjs — repeated failures pause an agent.
// Unit part: failReason/noteFailure/noteSuccess/failStreakLines in a mktemp
// state dir. End to end: fake kilo jobs whose logs show a paid model run
// through the real sweep (`constance jobs`) in a mktemp fake HOME; after the
// third in a row kilo is paused with a plain reason, judge() skips it, the Now
// line's pause note says it once, and a later clean kilo job clears it all.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { failReason, noteFailure, noteSuccess, failStreakLines, streakOf, STREAK_LIMIT, FAIL_STREAK } from "./constance-failstreak.mjs";
import { pauseAgent, activePauses, pauseLine } from "./constance-pauses.mjs";
import { pauseNote } from "./constance-board.mjs";
import { judge } from "./constance-agents.mjs";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-failstreak-")); break; } catch {}
}
assert.ok(root && path.isAbsolute(root));
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const names = (id) => ({ kilo: "Kilo Code", devin: "Devin" })[id] || "";
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const FREE = failReason("free-model");

// ---------------------------------------------------------------- unit
{
  const dir = fs.mkdtempSync(path.join(root, "unit-"));
  assert.equal(STREAK_LIMIT, 3);
  // Two in a row: counted, not paused yet.
  assert.deepEqual(noteFailure(dir, "kilo", FREE, { now: NOW }), { count: 1, paused: false });
  assert.deepEqual(noteFailure(dir, "kilo", FREE, { now: NOW }), { count: 2, paused: false });
  assert.deepEqual(failStreakLines(dir, names, NOW), [], "below the limit: no line");
  // A different reason starts over at 1.
  assert.deepEqual(noteFailure(dir, "kilo", failReason("guard"), { now: NOW }), { count: 1, paused: false });
  assert.equal(activePauses(dir, NOW).kilo, undefined);
  // Three of the same in a row: paused with a plain reason.
  noteFailure(dir, "kilo", FREE, { now: NOW });
  noteFailure(dir, "kilo", FREE, { now: NOW });
  assert.deepEqual(noteFailure(dir, "kilo", FREE, { now: NOW }), { count: 3, paused: true });
  const p = activePauses(dir, NOW).kilo;
  assert.equal(p.kind, FAIL_STREAK);
  assert.equal(p.reason, "3 jobs in a row failed the free-model check");
  assert.deepEqual(failStreakLines(dir, names, NOW), ["Kilo Code paused: 3 jobs in a row failed the free-model check."]);
  // Said once: the generic pause sentence leaves it out, pauseNote has it once.
  assert.equal(pauseLine(dir, NOW), "");
  const note = pauseNote(dir, NOW, names);
  assert.equal(note, "Kilo Code paused: 3 jobs in a row failed the free-model check.");
  // Two more: the count goes on (5), still one line.
  noteFailure(dir, "kilo", FREE, { now: NOW }); noteFailure(dir, "kilo", FREE, { now: NOW });
  assert.deepEqual(failStreakLines(dir, names, NOW), ["Kilo Code paused: 5 jobs in a row failed the free-model check."]);
  // judge() stops handing it jobs.
  const j = judge({ id: "kilo", name: "Kilo Code", installed: true, signedIn: true }, { now: NOW, pauses: activePauses(dir, NOW), sandbox: () => "" });
  assert.equal(j.available, false);
  assert.match(j.reason, /^paused: 5 jobs in a row failed the free-model check/);
  // A success clears the count and lifts the streak pause.
  assert.equal(noteSuccess(dir, "kilo", { now: NOW }), true);
  assert.equal(streakOf(dir, "kilo"), null);
  assert.equal(activePauses(dir, NOW).kilo, undefined);
  assert.deepEqual(failStreakLines(dir, names, NOW), []);
  // ...but never lifts a pause another rule made (a rate limit, an owner pause).
  pauseAgent(dir, "devin", { reason: "Upgrade to Pro", kind: "quota", until: NOW + 60e3, now: NOW });
  noteSuccess(dir, "devin", { now: NOW });
  assert.ok(activePauses(dir, NOW).devin, "a quota pause stays");
  // Judge reasons: digits don't make a different reason.
  assert.equal(failReason("judge", "exit 3 after 12 s").key, failReason("judge", "exit 7 after 40 s").key);
  assert.notEqual(failReason("judge", "denied").key, failReason("judge", "no JSON result object").key);
  // Ordinary outcomes must not count: unknown kinds are null.
  assert.equal(failReason("success"), null);
  assert.deepEqual(noteFailure(dir, "grok", null, { now: NOW }), { count: 0, paused: false });
  // A broken file is no streak, never an error.
  fs.writeFileSync(path.join(dir, "fail-streaks.json"), "{not json");
  assert.equal(streakOf(dir, "kilo"), null);
  assert.deepEqual(noteFailure(dir, "kilo", FREE, { now: NOW }), { count: 1, paused: false });
}

// ---------------------------------------------------------------- end to end
const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");
const proj = path.join(root, "proj"), tmp = path.join(root, "tmp"), logs = path.join(root, "logs");
for (const d of [fakeHome, tabs, storeDir, proj, tmp, logs, path.join(proj, ".constance"), path.join(fakeHome, ".local", "bin"), path.join(fakeHome, "Projects")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(proj, "a.txt"), "a\n");
const git = (...a) => spawnSync("git", ["-C", proj, ...a], { encoding: "utf8" });
git("init", "-q"); git("-c", "user.email=t@t", "-c", "user.name=t", "add", "."); git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({}));
const proc = path.join(root, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

const deadPid = spawnSync("true").pid || 999999;
const paidLog = `{"type":"step","part":{"providerID":"openai","modelID":"gpt-5","cost":0.42}}\n`;
const freeLog = `{"type":"step","part":{"providerID":"kilo","modelID":"kilo-auto/free","cost":0}}\n`;
const writeLog = (name, text) => { const f = path.join(logs, name); fs.writeFileSync(f, text); return f; };
const base = { status: "running", dir: proj, files: [], task: "fail streak check", startedAt: Date.now() - 60e3, pid: deadPid };
const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });
const seed = (jobs, next) => fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal: null, jobs, next, guards: {} }, null, 2) + "\n");
const readJobs = () => JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;

// Wave 1: two paid kilo jobs and one ordinary grok job with a done file.
seed([
  { ...base, id: 1, agent: "kilo", log: writeLog("k1.log", paidLog) },
  { ...base, id: 2, agent: "kilo", log: writeLog("k2.log", paidLog) },
  { ...base, id: 3, agent: "grok", log: writeLog("g3.log", "All done.\n") },
], 4);
fs.writeFileSync(path.join(proj, ".constance", "done-3.json"), JSON.stringify({ summary: "did it", commit: "" }));
let r = run("jobs");
assert.equal(r.status, 0, r.stderr);
assert.equal(readJobs().find((j) => j.id === 1).status, "failed");
assert.equal(streakOf(storeDir, "kilo").count, 2, "two paid runs in a row counted");
assert.equal(activePauses(storeDir).kilo, undefined, "two is not yet a streak");
assert.equal(streakOf(storeDir, "grok"), null, "a clean grok job counts nothing");

// Wave 2: the third paid kilo job pauses kilo.
seed([...readJobs(), { ...base, id: 4, agent: "kilo", log: writeLog("k4.log", paidLog) }], 5);
r = run("jobs");
assert.equal(r.status, 0, r.stderr);
const p = activePauses(storeDir).kilo;
assert.ok(p, "kilo paused after three failed free-model checks in a row");
assert.equal(p.kind, FAIL_STREAK);
assert.equal(p.reason, "3 jobs in a row failed the free-model check");
assert.equal(pauseNote(storeDir, Date.now(), names), "Kilo Code paused: 3 jobs in a row failed the free-model check.");
const logText = fs.readFileSync(path.join(storeDir, "log.jsonl"), "utf8");
assert.match(logText, /kilo paused: 3 jobs in a row failed the free-model check/);

// Wave 3: a kilo job already running comes back clean -> count and pause gone.
seed([...readJobs(), { ...base, id: 5, agent: "kilo", log: writeLog("k5.log", freeLog) }], 6);
fs.writeFileSync(path.join(proj, ".constance", "done-5.json"), JSON.stringify({ summary: "clean", commit: "" }));
r = run("jobs");
assert.equal(r.status, 0, r.stderr);
assert.equal(readJobs().find((j) => j.id === 5).status, "finished");
assert.equal(streakOf(storeDir, "kilo"), null, "a success clears the count");
assert.equal(activePauses(storeDir).kilo, undefined, "a success lifts the streak pause");
assert.equal(pauseNote(storeDir, Date.now(), names), "");

console.log("constance-failstreak: ok");
