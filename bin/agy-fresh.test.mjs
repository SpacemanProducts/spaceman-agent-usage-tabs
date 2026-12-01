// End-to-end check for a FRESH Antigravity account (item 3): what bin/agy.mjs
// prints and what bin/collect.mjs keeps in data.json when Google's quota reply
// carries untouched buckets.
//
//   Free reply (real shape, 2026-11-28): one "Claude and GPT models" pool whose
//   3p-5h and 3p-weekly buckets both report remainingFraction 1 and NO resetTime
//   (the reset time only appears after first use). agy.mjs must print two bars,
//   "Claude/GPT Session" then "Claude/GPT Weekly", percent 0, resetsAt "" and
//   resetNote "reset time appears after first use" — and collect.mjs must keep
//   both bars and the note in data.json (not greyed out, not dropped).
//
//   Ultra-like reply: Gemini and Claude/GPT pools, each with a 5-hour and a
//   weekly bucket carrying resetTimes -> four bars, Session before Weekly per
//   pool, no resetNote anywhere.
//
// No real credential, CLI or endpoint is touched: HOME/XDG_* point into mkdtemp
// dirs, PATH holds only stubs (secret-tool, agy, node and the Omarchy helpers),
// a NODE_OPTIONS preload hides /usr/bin and /usr/local/bin executables from
// collect.mjs's install check, globalThis.fetch is replaced by an --import
// preload answering from a per-test spec file, and the collect run pre-seeds
// live-models.json fresh so `agy models` is never spawned.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const agyScript = path.join(here, "agy.mjs");
const collectScript = path.join(here, "collect.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-fresh-"));

// ---------------------------------------------------------------- stubs
const stubBin = path.join(tmp, "stub-bin");
fs.mkdirSync(stubBin, { recursive: true });
const writeStub = (name, body) => {
  const p = path.join(stubBin, name);
  fs.writeFileSync(p, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(p, 0o755);
};
// secret-tool: always "no entry" (exit 1, no stdout) so the token file wins.
writeStub("secret-tool", "exit 1");
// agy: `agy models` is the login kick / live-models probe. Fresh token means it
// should never run; if it does, succeed silently and offline.
writeStub("agy", `echo kick >> "$STUB_AGY_LOG"\nexit 0`);
writeStub("omarchy-agent-usage-update", "exit 0");
writeStub("omarchy-agent-account-list", "echo '[]'");
writeStub("notify-send", "exit 0");
fs.symlinkSync(process.execPath, path.join(stubBin, "node"));

// collect.mjs always appends /usr/local/bin and /usr/bin to its own PATH, so
// this preload hides executables there from its install check; only stubs count.
const fsGuard = path.join(tmp, "hide-system-executables.mjs");
fs.writeFileSync(fsGuard, `import fs from "node:fs";
const realAccessSync = fs.accessSync;
fs.accessSync = function accessSync(p, mode) {
  const file = String(p);
  if (typeof mode === "number" && (mode & fs.constants.X_OK) && (file.startsWith("/usr/bin/") || file.startsWith("/usr/local/bin/"))) {
    const e = new Error(\`ENOENT: no such file or directory, access '\${file}'\`);
    e.code = "ENOENT";
    throw e;
  }
  return realAccessSync.apply(this, arguments);
};
`);
const FS_GUARD_IMPORT = pathToFileURL(fsGuard).href;

// Fetch stub loaded via --import: replaces globalThis.fetch inside whatever
// node process imports it (agy.mjs directly, and collect.mjs's ownScript child
// through NODE_OPTIONS). Spec file maps endpoint -> {body}|{raw}|{status};
// every request is logged with its auth header.
const fetchStub = path.join(tmp, "fetch-stub.mjs");
fs.writeFileSync(fetchStub, `import fs from "node:fs";
const spec = JSON.parse(fs.readFileSync(process.env.AGY_FETCH_SPEC, "utf8"));
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const ep = u.includes("loadCodeAssist") ? "assist" : u.includes("retrieveUserQuotaSummary") ? "quota" : "other";
  fs.appendFileSync(process.env.AGY_FETCH_LOG, JSON.stringify({ ep, auth: opts.headers?.Authorization || "" }) + "\\n");
  const c = spec[ep] || spec.other || { status: 500 };
  const payload = c.raw !== undefined ? c.raw : JSON.stringify(c.body ?? {});
  return new Response(payload, { status: c.status || 200 });
};
`);
const FETCH_IMPORT = pathToFileURL(fetchStub).href;

// ---------------------------------------------------------------- fixtures
const FUTURE = "2099-01-01T00:00:00Z";
const FREE_TOKEN = { token: { access_token: "agy-fresh-tok", expiry: FUTURE } };

// The real Free-account quota reply: both Claude/GPT buckets untouched, no resetTime.
const FREE_QUOTA = { groups: [{ displayName: "Claude and GPT models", buckets: [
  { bucketId: "3p-weekly", remainingFraction: 1 },
  { bucketId: "3p-5h", remainingFraction: 1 },
] }] };
// Ultra-like: two pools x (5h + weekly), every bucket used and reset-dated.
const ULTRA_QUOTA = { groups: [
  { displayName: "Gemini models", buckets: [
    { bucketId: "g-5h", window: "5-hour", remainingFraction: 0.25, resetTime: "2026-12-05T12:00:00Z" },
    { bucketId: "g-weekly", window: "weekly", remainingFraction: 0.5, resetTime: "2026-12-12T12:00:00Z" },
  ] },
  { displayName: "Claude and GPT models", buckets: [
    { bucketId: "3p-5h", window: "5-hour", remainingFraction: 0.75, resetTime: "2026-12-05T18:00:00Z" },
    { bucketId: "3p-weekly", window: "weekly", remainingFraction: 1, resetTime: "2026-12-12T18:00:00Z" },
  ] },
] };
const ULTRA_ASSIST = { cloudaicompanionProject: { id: "proj-ultra" }, paidTier: { id: "ultra-tier", name: "Google AI Ultra" } };

let seq = 0;
// A fake home good enough for agy.mjs: token file + XDG dirs + stub PATH.
function fixture(name, spec) {
  const n = ++seq;
  const dir = path.join(tmp, `f${String(n).padStart(2, "0")}-${name}`);
  const home = path.join(dir, "home");
  const agyDir = path.join(dir, "agy");
  const xdg = path.join(dir, "xdg");
  for (const d of [home, agyDir, path.join(xdg, "state"), path.join(xdg, "config"), path.join(xdg, "cache")])
    fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(agyDir, "antigravity-oauth-token"), JSON.stringify(FREE_TOKEN));

  const specFile = path.join(dir, "fetch-spec.json");
  fs.writeFileSync(specFile, JSON.stringify(spec));
  const fetchLog = path.join(dir, "fetch.log");
  const kickLog = path.join(dir, "kicks.log");
  const env = {
    ...process.env,
    HOME: home, XDG_STATE_HOME: path.join(xdg, "state"), XDG_CONFIG_HOME: path.join(xdg, "config"),
    XDG_CACHE_HOME: path.join(xdg, "cache"), XDG_RUNTIME_DIR: path.join(dir, "runtime"),
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
    PATH: stubBin, AGY_DIR: agyDir,
    AGY_FETCH_SPEC: specFile, AGY_FETCH_LOG: fetchLog, STUB_AGY_LOG: kickLog,
  };
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true });
  const runAgy = () => spawnSync(process.execPath, ["--import", FETCH_IMPORT, agyScript], { encoding: "utf8", timeout: 30000, env });
  const fetchCalls = () => (fs.existsSync(fetchLog) ? fs.readFileSync(fetchLog, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []);
  const kicks = () => (fs.existsSync(kickLog) ? fs.readFileSync(kickLog, "utf8").trim().split("\n").filter(Boolean).length : 0);
  return { dir, home, agyDir, xdg, env, runAgy, fetchCalls, kicks };
}
const out = (r) => { assert.equal(r.status, 0, `agy.mjs exited ${r.status}: ${r.stderr}`); return JSON.parse(r.stdout); };
const iso = (s) => new Date(s).toISOString();

// ================================================================ 1. Free reply -> agy.mjs
{
  const f = fixture("free", {
    assist: { body: { cloudaicompanionProject: { id: "proj-free" }, paidTier: { id: "free-tier", name: "Antigravity Free" } } },
    quota: { body: FREE_QUOTA },
  });
  const j = out(f.runAgy());
  assert.equal(j.status, "Google reports no Gemini limit for this plan.");
  assert.equal(j.plan, "Free");
  assert.deepEqual(j.limits, [
    { title: "Claude/GPT Session", percent: 0, resetsAt: "", resetNote: "reset time appears after first use" },
    { title: "Claude/GPT Weekly", percent: 0, resetsAt: "", resetNote: "reset time appears after first use" },
  ]);
  assert.equal(f.fetchCalls().length, 2, "assist + quota, nothing else");
  assert.equal(f.kicks(), 0, "a fresh token never kicks agy");
}

// ================================================================ 2. Ultra-like reply -> agy.mjs
{
  const f = fixture("ultra", {
    assist: { body: ULTRA_ASSIST },
    quota: { body: ULTRA_QUOTA },
  });
  const j = out(f.runAgy());
  assert.equal(j.status, "", "a plan with Gemini buckets reports no status");
  assert.equal(j.plan, "Ultra");
  assert.deepEqual(j.limits, [
    { title: "Gemini Session", percent: 0.75, resetsAt: iso("2026-12-05T12:00:00Z") },
    { title: "Gemini Weekly", percent: 0.5, resetsAt: iso("2026-12-12T12:00:00Z") },
    { title: "Claude/GPT Session", percent: 0.25, resetsAt: iso("2026-12-05T18:00:00Z") },
    { title: "Claude/GPT Weekly", percent: 0, resetsAt: iso("2026-12-12T18:00:00Z") },
  ]);
  assert.ok(j.limits.every((l) => !("resetNote" in l)), "resetTimes present -> no resetNote");
}

// ================================================================ 3. collect.mjs end to end, offline
// Same fake home, but through the real orchestrator: ownScript spawns
// `node agy.mjs` as a child, so NODE_OPTIONS carries the fetch-stub --import
// into it. PATH is stubBin only (collect.mjs's own system-dir append is
// neutralized by the install-check preload); live-models.json is pre-seeded
// fresh so `agy models` is never spawned. The antigravity tab in data.json must
// keep both bars and the resetNote.
{
  const f = fixture("collect", {
    assist: { body: { cloudaicompanionProject: { id: "proj-free" }, paidTier: { id: "free-tier", name: "Antigravity Free" } } },
    quota: { body: FREE_QUOTA },
  });
  const outDir = path.join(f.home, ".local", "state", "omarchy", "agent-usage-tabs");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "live-models.json"),
    JSON.stringify({ antigravity: { at: Date.now(), models: [{ id: "m", name: "M" }] } }));

  const env = {
    ...f.env,
    PATH: stubBin,
    CLAUDE_CONFIG_DIR: path.join(f.home, ".claude"),
    GROK_HOME: path.join(f.home, ".grok"),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import ${FETCH_IMPORT}`, `--import ${FS_GUARD_IMPORT}`].filter(Boolean).join(" "),
  };
  delete env.XDG_STATE_HOME;
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const r = spawnSync(process.execPath, [collectScript], { encoding: "utf8", env, timeout: 240000 });
  assert.equal(r.status, 0, `collect.mjs failed:\n${r.stderr}\n${r.stdout}`);

  const data = JSON.parse(fs.readFileSync(path.join(outDir, "data.json"), "utf8"));
  const agy = data.agents.find((a) => a.id === "antigravity");
  assert.ok(agy, "antigravity keeps its tab");
  assert.equal(agy.installed, true);
  assert.deepEqual(agy.limits, [
    { title: "Claude/GPT Session", percent: 0, resetsAt: "", resetNote: "reset time appears after first use" },
    { title: "Claude/GPT Weekly", percent: 0, resetsAt: "", resetNote: "reset time appears after first use" },
  ], "both bars survive collect.mjs with their resetNote");
  assert.equal(f.fetchCalls().length, 2, "the collect run reached only the stubbed endpoints");
}

console.log("agy-fresh: all checks passed");
