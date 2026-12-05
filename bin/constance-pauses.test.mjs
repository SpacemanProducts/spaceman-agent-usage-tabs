// bin/constance-pauses.mjs: agent pauses in agent-pauses.json — pauseAgent's
// default 30-minute TTL and explicit until, activePauses dropping (and pruning)
// expired entries, isPaused, clearPause, pauseLine's one calm sentence (and ""
// when nothing is paused), and a missing or malformed file reading as {}.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PAUSE_TTL_MS, pauseAgent, activePauses, isPaused, clearPause, pauseLine } from "./constance-pauses.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-pauses-"));
const file = path.join(dir, "agent-pauses.json");
const T0 = 1_800_000_000_000;
const MIN = 60e3;

// Missing file: everything reads empty, clearing is a no-op.
assert.deepEqual(activePauses(dir, T0), {});
assert.equal(isPaused(dir, "devin", T0), false);
assert.equal(clearPause(dir, "devin"), false);
assert.equal(pauseLine(dir, T0), "");
assert.equal(fs.existsSync(file), false, "reads never create the file");

// pauseAgent with until null gets the default TTL from now.
const p1 = pauseAgent(dir, "devin", { reason: "Upgrade to Pro", now: T0 });
assert.deepEqual(p1, { reason: "Upgrade to Pro", kind: "", at: T0, until: T0 + PAUSE_TTL_MS });
assert.equal(PAUSE_TTL_MS, 30 * MIN);
const raw = JSON.parse(fs.readFileSync(file, "utf8"));
assert.deepEqual(raw.devin, p1, "the pause landed in agent-pauses.json");

// Explicit until wins over the TTL; a second agent pauses independently.
const until2 = T0 + 10 * MIN;
const p2 = pauseAgent(dir, "claude", { reason: "", until: until2, now: T0 + MIN });
assert.equal(p2.until, until2);
assert.equal(p2.at, T0 + MIN);
assert.equal(p2.reason, "");

// activePauses returns only what is still in force at `now`.
assert.deepEqual(Object.keys(activePauses(dir, T0 + 2 * MIN)).sort(), ["claude", "devin"]);
assert.equal(isPaused(dir, "devin", T0 + 2 * MIN), true);
assert.equal(isPaused(dir, "claude", T0 + 2 * MIN), true);

// Past claude's until it is gone — and pruned from the file.
const after = T0 + 11 * MIN;
assert.deepEqual(Object.keys(activePauses(dir, after)), ["devin"]);
assert.equal(isPaused(dir, "claude", after), false);
assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))), ["devin"], "expired entries are pruned");

// Past devin's until too: nothing left, file emptied but still valid JSON.
const later = T0 + PAUSE_TTL_MS + MIN;
assert.deepEqual(activePauses(dir, later), {});
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {});
assert.equal(pauseLine(dir, later), "");

// pauseLine: one calm sentence with the reason, HH:MM local, capitalized agent.
const at = new Date(T0 + 5 * MIN);
const hh = String(at.getHours()).padStart(2, "0"), mm = String(at.getMinutes()).padStart(2, "0");
pauseAgent(dir, "devin", { reason: "Upgrade to Pro", until: T0 + 90 * MIN, now: T0 });
pauseAgent(dir, "grok", { until: T0 + 45 * MIN, now: T0 }); // soonest expiry speaks, no reason
const untilGrok = new Date(T0 + 45 * MIN);
const gh = String(untilGrok.getHours()).padStart(2, "0"), gm = String(untilGrok.getMinutes()).padStart(2, "0");
assert.equal(pauseLine(dir, T0 + 5 * MIN), `Grok paused; tries again at ${gh}:${gm}.`);
// With only the reasoned pause left it reads like the spec's example.
clearPause(dir, "grok");
const untilDevin = new Date(T0 + 90 * MIN);
const dh = String(untilDevin.getHours()).padStart(2, "0"), dm = String(untilDevin.getMinutes()).padStart(2, "0");
assert.equal(pauseLine(dir, T0 + 5 * MIN), `Devin paused: said Upgrade to Pro; tries again at ${dh}:${dm}.`);
// clearPause lifts a pause and reports whether one existed.
assert.equal(clearPause(dir, "devin"), true);
assert.equal(isPaused(dir, "devin", T0), false);
assert.equal(clearPause(dir, "devin"), false);
assert.deepEqual(activePauses(dir, T0), {});
// Expired (or absent) pauses produce no line.
assert.equal(pauseLine(dir, T0 + 95 * MIN), "");

// Malformed JSON reads as {}, and a fresh pause overwrites it cleanly.
fs.writeFileSync(file, "{not json!!");
assert.deepEqual(activePauses(dir, T0), {});
assert.equal(isPaused(dir, "devin", T0), false);
assert.equal(pauseLine(dir, T0), "");
assert.equal(clearPause(dir, "devin"), false);
pauseAgent(dir, "devin", { now: T0 });
assert.equal(isPaused(dir, "devin", T0), true);
assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))), ["devin"]);

// Non-object JSON and entries without a usable `until` are not pauses.
fs.writeFileSync(file, JSON.stringify([1, 2, 3]));
assert.deepEqual(activePauses(dir, T0), {});
fs.writeFileSync(file, JSON.stringify({ devin: { reason: "x" }, claude: "nope", ok: { reason: "", at: T0, until: T0 + MIN } }));
assert.deepEqual(Object.keys(activePauses(dir, T0)), ["ok"]);

fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-pauses.test.mjs: ok");
