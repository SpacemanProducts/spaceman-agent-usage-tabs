// Antigravity quota pools disappearing must never drop the tab's data or
// turn into an error: agy.mjs is run as the real collector command against a
// mktemp fake home, with secret-tool/agy stubbed off PATH and fetch answered
// by an --import preload from a per-case spec (same technique as
// agy.deep.test.mjs). Cases: every pool present, one pool missing (the
// post-Nov-30 free shape: only a Gemini pool), and zero pools — plus a
// malformed group under AGY_DEBUG_RAW, which used to throw inside the debug
// dump and discard every meter as "limits unavailable".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "agy.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pool-"));

const stubBin = path.join(tmp, "stub-bin");
fs.mkdirSync(stubBin, { recursive: true });
for (const [name, body] of [["secret-tool", "exit 1"], ["agy", "exit 0"]]) {
  const p = path.join(stubBin, name);
  fs.writeFileSync(p, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(p, 0o755);
}

const fetchStub = path.join(tmp, "fetch-stub.mjs");
fs.writeFileSync(fetchStub, `import fs from "node:fs";
const spec = JSON.parse(fs.readFileSync(process.env.AGY_FETCH_SPEC, "utf8"));
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const ep = u.includes("loadCodeAssist") ? "assist" : u.includes("retrieveUserQuotaSummary") ? "quota" : "other";
  const c = spec[ep] || spec.other || { status: 500 };
  if (c.throw) throw new Error("network down");
  if (c.badjson) return new Response("not json{", { status: c.status || 200 });
  const payload = c.raw !== undefined ? c.raw : JSON.stringify(c.body ?? {});
  return new Response(payload, { status: c.status || 200 });
};
`);
const FETCH_ARGS = ["--import", pathToFileURL(fetchStub).href];

const R = "2026-12-05T00:00:00Z";
const ASSIST = { body: { cloudaicompanionProject: { id: "proj-1" }, paidTier: { id: "free", name: "Google AI Free" } } };
const FRESH_TOKEN = { token: { access_token: "tok-pool", expiry: "2099-01-01T00:00:00Z" } };

let seq = 0;
function run(name, quotaBody, extraEnv = {}) {
  const n = ++seq;
  const dir = path.join(tmp, `f${String(n).padStart(2, "0")}-${name}`);
  const home = path.join(dir, "home"), agyDir = path.join(dir, "agy"), state = path.join(dir, "state");
  for (const d of [home, agyDir, state]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(agyDir, "antigravity-oauth-token"), JSON.stringify(FRESH_TOKEN));
  const specFile = path.join(dir, "fetch-spec.json");
  fs.writeFileSync(specFile, JSON.stringify({ assist: ASSIST, quota: { body: quotaBody } }));
  const r = spawnSync(process.execPath, [...FETCH_ARGS, script], {
    encoding: "utf8", timeout: 30000,
    env: {
      ...process.env,
      HOME: home, AGY_DIR: agyDir, XDG_STATE_HOME: state,
      PATH: stubBin, AGY_FETCH_SPEC: specFile,
      ...extraEnv,
    },
  });
  assert.equal(r.status, 0, `agy.mjs exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const NO_QUOTA = "Antigravity reported no quota windows.";

// 1. Every pool present: both windows of both pools become their own bars.
{
  const j = run("all-pools", { groups: [
    { displayName: "Gemini models", buckets: [
      { bucketId: "gemini-5h", window: "5-hour", remainingFraction: 0.5, resetTime: R },
      { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.7, resetTime: R }] },
    { displayName: "Claude and GPT models", buckets: [
      { bucketId: "3p-5h", window: "5-hour", remainingFraction: 0.4, resetTime: R },
      { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.6, resetTime: R }] },
  ] });
  assert.equal(j.status, "");
  assert.deepEqual(j.limits.map((l) => l.title),
    ["Gemini Session", "Gemini Weekly", "Claude/GPT Session", "Claude/GPT Weekly"]);
  assert.equal(j.plan, "Free");
}

// 2. One pool gone (the free plan after the pool reshuffle reports only a
//    Gemini pool): its bars still show, status stays clean.
{
  const j = run("gemini-only", { groups: [
    { displayName: "Gemini 4 Hydrogen", buckets: [
      { bucketId: "hydrogen-5h", window: "5-hour", remainingFraction: 0.8, resetTime: R },
      { bucketId: "hydrogen-weekly", window: "weekly", remainingFraction: 0.9, resetTime: R }] },
  ] });
  assert.equal(j.status, "");
  assert.deepEqual(j.limits.map((l) => [l.title, l.percent]),
    [["Gemini Session", 0.19999999999999996], ["Gemini Weekly", 0.09999999999999998]]);
}
{
  // A non-Gemini pool alone keeps its bars and gets the honest no-Gemini line.
  const j = run("claude-only", { groups: [
    { displayName: "Claude and GPT models", buckets: [{ bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.5, resetTime: R }] },
  ] });
  assert.equal(j.status, "Google reports no Gemini limit for this plan.");
  assert.deepEqual(j.limits.map((l) => l.title), ["Claude/GPT Weekly"]);
}

// 3. No pools at all: empty groups, missing keys, null — the tab keeps one
//    calm status line, no meters, no invented 0%.
for (const [name, body] of [
  ["zero-pools", { groups: [] }],
  ["empty-object", {}],
  ["groups-junk", { groups: "junk", buckets: "junk" }],
]) {
  const j = run(name, body);
  assert.deepEqual(j.limits, [], `${name}: no fake meters`);
  assert.equal(j.status, NO_QUOTA, `${name}: calm status`);
  assert.equal(j.plan, "Free", `${name}: plan still read`);
}
{
  // Groups exist but every bucket is unusable: same calm line.
  const j = run("pools-no-usable-buckets", { groups: [
    { displayName: "Gemini models", buckets: [{ disabled: true, remainingFraction: 0.5 }, { window: "weekly" }] },
  ] });
  assert.deepEqual(j.limits, []);
  assert.equal(j.status, NO_QUOTA);
}

// 4. AGY_DEBUG_RAW diagnostics must never sink the run: a group whose
//    buckets is not an array, or holds null, used to throw inside the debug
//    dump and report "limits unavailable" for the whole payload.
{
  const j = run("debug-bad-buckets", { groups: [
    { displayName: "Gemini models", buckets: "junk" },
    { displayName: "Claude and GPT models", buckets: [{ bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.5, resetTime: R }] },
  ] }, { AGY_DEBUG_RAW: "1" });
  assert.deepEqual(j.limits.map((l) => l.title), ["Claude/GPT Weekly"], "healthy pool survives a malformed sibling");
  assert.equal(j.status, "Google reports no Gemini limit for this plan.");
}
{
  const j = run("debug-null-bucket", { groups: [
    { displayName: "Gemini models", buckets: [null, { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, resetTime: R }] },
  ] }, { AGY_DEBUG_RAW: "1" });
  assert.deepEqual(j.limits.map((l) => l.title), ["Gemini Weekly"]);
  assert.equal(j.status, "");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("agy-pool: all tests passed");
