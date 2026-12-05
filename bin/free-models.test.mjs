// bin/free-models.test.mjs — free windows end, the live list is checked.
// Fake `devin models` listings only (no real CLI, home or network): a Devin
// catalog window that has ended plus a listing with a NEW free model. Covers
// the free-marker scan (and ordinary notes that must not count), the window
// checks, the automatic live-list refetch (live-models.mjs with a catalog,
// refresh-models.mjs), pickDevinModel's fallback, the agent row's wording,
// and end to end the real `constance agents` command in a mktemp fake HOME.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { freeInListing, windowsFor, allWindowsEnded, windowEndedSince, readLiveFree } from "./free-models.mjs";
import { liveModels } from "./live-models.mjs";
import { refreshModels } from "./refresh-models.mjs";
import { pickDevinModel } from "./devin-model.mjs";
import { judge } from "./constance-agents.mjs";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "free-models-")); break; } catch {}
}
assert.ok(root && path.isAbsolute(root));
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const ENDED = "2026-12-04T18:00:00Z";
const ENDED_MS = Date.parse(ENDED);
const NOW = ENDED_MS + 24 * 3600e3;
const CATALOG = { agents: { devin: { freeWindows: [{ model: "SWE-2 Flash", until: ENDED, note: "test" }] } } };
// After the window: SWE-2 Flash is paid now, a new SWE-3 Lite family is free.
const LISTING = `Available models

SWE-2 Flash (swe-2-flash)
  swe-2-flash-low      SWE-2 Flash Low      [Paid]
  swe-2-flash-medium   SWE-2 Flash Medium   [262K context, 1x credits]

SWE-3 Lite (swe-3-lite)
  swe-3-lite-low       SWE-3 Lite Low       [Free]
  swe-3-lite-medium    SWE-3 Lite Medium    [200K context, Free]

Claude Fable 5.2 (claude-fable-5.2)
  claude-fable-5.2     Claude Fable 5.2     [free trial ended]
  claude-opus-5.5      Claude Opus 5.5      [not free, 3x credits]
`;
// The same CLI with nothing free.
const NO_FREE = LISTING.replace(/\[Free\]/g, "[Paid]").replace("200K context, Free", "200K context, 2x credits");

// ---------------------------------------------------------------- free markers
{
  const free = freeInListing("devin", LISTING);
  assert.deepEqual(free.map((m) => m.id), ["swe-3-lite-low", "swe-3-lite-medium"], "only rows marked exactly Free");
  assert.deepEqual(freeInListing("devin", NO_FREE), [], "ordinary notes ('free trial ended', 'not free', credits) never count");
  assert.equal(freeInListing("grok", "Available models:\n  * grok-4.7"), null, "an agent with no free-marker parser: null");
  assert.deepEqual(freeInListing("devin", "garbage"), []);
}

// ---------------------------------------------------------------- windows
{
  assert.equal(windowsFor(CATALOG, "devin").length, 1);
  assert.equal(allWindowsEnded(CATALOG, "devin", NOW), true);
  assert.equal(allWindowsEnded(CATALOG, "devin", ENDED_MS - 1), false, "still open before its until");
  assert.equal(allWindowsEnded(CATALOG, "kilo", NOW), false, "no windows is not 'ended'");
  assert.equal(windowEndedSince(CATALOG, "devin", ENDED_MS - 3600e3, NOW), true, "fetched before the end: refetch");
  assert.equal(windowEndedSince(CATALOG, "devin", ENDED_MS + 60e3, NOW), false, "fetched after the end: fresh");
  assert.equal(windowEndedSince(CATALOG, "devin", 0, ENDED_MS - 1), false, "not ended yet");
}

// ---------------------------------------------------------------- automatic refetch
{
  const dir = fs.mkdtempSync(path.join(root, "live-"));
  const file = path.join(dir, "live-models.json");
  const at = NOW - 3600e3; // fetched 1 h ago, but the window ended 24 h ago -> that fetch is after the end
  let calls = 0;
  const run = () => { calls++; return LISTING; };
  fs.writeFileSync(file, JSON.stringify({ devin: { at, models: [{ id: "swe-2-flash", name: "SWE-2 Flash" }] } }));
  liveModels("devin", { stateDir: dir, now: NOW, run, catalog: CATALOG });
  assert.equal(calls, 0, "fetched after the window ended and inside the TTL: cache kept");
  // A list fetched before the window ended (still inside the TTL) is refetched once.
  const t2 = ENDED_MS + 3600e3;
  fs.writeFileSync(file, JSON.stringify({ devin: { at: ENDED_MS - 3600e3, models: [{ id: "swe-2-flash", name: "SWE-2 Flash" }] } }));
  liveModels("devin", { stateDir: dir, now: t2, run, catalog: CATALOG });
  assert.equal(calls, 1, "the window ended since the fetch: refetched automatically");
  assert.deepEqual(readLiveFree(dir, "devin").map((m) => m.id), ["swe-3-lite-low", "swe-3-lite-medium"], "the cache keeps the free list");
  liveModels("devin", { stateDir: dir, now: t2 + 60e3, run, catalog: CATALOG });
  assert.equal(calls, 1, "after the refetch the list is fresh again");
  // Without a catalog the old TTL rule stands (no refetch).
  fs.writeFileSync(file, JSON.stringify({ devin: { at: ENDED_MS - 3600e3, models: [{ id: "swe-2-flash", name: "SWE-2 Flash" }] } }));
  liveModels("devin", { stateDir: dir, now: t2, run });
  assert.equal(calls, 1, "no catalog: cache kept");
  // A failed refetch is tried once, not on every collector run.
  let fails = 0;
  const bad = () => { fails++; return ""; };
  liveModels("devin", { stateDir: dir, now: t2, run: bad, catalog: CATALOG });
  liveModels("devin", { stateDir: dir, now: t2 + 300e3, run: bad, catalog: CATALOG });
  assert.equal(fails, 1, "a failed window-end refetch is not repeated every run");
  // refreshModels (after a finished job) refetches for an ended window too.
  fs.writeFileSync(file, JSON.stringify({ devin: { at: ENDED_MS - 3600e3, models: [{ id: "swe-2-flash", name: "SWE-2 Flash" }] } }));
  const r = refreshModels("devin", { stateDir: dir, now: t2, run, catalog: CATALOG });
  assert.equal(r.due, true);
  assert.match(r.why, /free model window ended/);
  const r2 = refreshModels("devin", { stateDir: dir, now: t2 + 60e3, run, catalog: CATALOG });
  assert.equal(r2.due, false, "fresh after the refetch");
  // The collector passes the catalog in (wiring guard).
  const src = fs.readFileSync(new URL("./collect.mjs", import.meta.url), "utf8");
  assert.match(src, /liveModels\(a\.id, \{[^}]*catalog: modelCat/);
}

// ---------------------------------------------------------------- the pick
{
  const live = [{ id: "swe-2-flash", name: "SWE-2 Flash" }, { id: "swe-3-lite", name: "SWE-3 Lite" }];
  const liveFree = freeInListing("devin", LISTING);
  const off = pickDevinModel({ catalog: CATALOG, liveModels: live, now: NOW });
  assert.equal(off.on, false, "no free model in the live list: off as before");
  assert.match(off.why, /free models ended/);
  const on = pickDevinModel({ catalog: CATALOG, liveModels: live, now: NOW, liveFree });
  assert.equal(on.on, true);
  assert.equal(on.free, true);
  assert.equal(on.liveFree, true);
  assert.equal(on.model, "swe-3-lite-medium", "the -medium tier is preferred");
  assert.match(on.why, /marked free in Devin's own model list/);
  // A free live model beats the owner's paid plan quota.
  const q = pickDevinModel({ catalog: CATALOG, liveModels: live, now: NOW, liveFree, settings: { constanceDevinPlanQuota: true }, limitsReadable: true });
  assert.equal(q.model, "swe-3-lite-medium");
  assert.equal(q.free, true);
  // An open window still wins over the live free list.
  const open = pickDevinModel({ catalog: CATALOG, liveModels: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }], now: ENDED_MS - 60e3, liveFree });
  assert.equal(open.model, "swe-2-flash-medium");
  assert.equal(open.liveFree, undefined);
  // Empty or junk free lists change nothing.
  assert.equal(pickDevinModel({ catalog: CATALOG, liveModels: live, now: NOW, liveFree: [] }).on, false);
  assert.equal(pickDevinModel({ catalog: CATALOG, liveModels: live, now: NOW, liveFree: [{ id: "bad id; rm -rf" }] }).on, false);

  // The agent row says so.
  const a = { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] };
  const row = judge(a, { now: NOW, generatedAt: NOW, sandbox: () => "", devinPick: on, pauses: {} });
  assert.equal(row.available, true, row.reason);
  assert.match(row.reason, /free model swe-3-lite-medium from its live list/);
  const plain = judge(a, { now: NOW, generatedAt: NOW, sandbox: () => "", devinPick: { on: true, model: "swe-2-flash-medium", free: true, why: "free until x" }, pauses: {} });
  assert.ok(!/live list/.test(plain.reason), "an ordinary window pick keeps its old wording");
}

// ---------------------------------------------------------------- end to end
{
  const CLI = new URL("./constance.mjs", import.meta.url).pathname;
  const home = path.join(root, "home"), state = path.join(root, "state");
  const tabs = path.join(state, "omarchy/agent-usage-tabs");
  for (const d of [tabs, path.join(home, "Projects"), path.join(root, "tmp")]) fs.mkdirSync(d, { recursive: true });
  // The repo's own catalog: Devin's SWE-2 Flash window ended 2026-12-04.
  assert.ok(Date.now() > ENDED_MS, "this check needs the real catalog window to have ended");
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] }] }));
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(home, ".local", "share"), TMPDIR: path.join(root, "tmp"), SQUAD_PROJECTS: path.join(home, "Projects") };
  delete env.CONSTANCE_INSTANCE;
  const agents = () => { const r = spawnSync("node", [CLI, "agents"], { env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.split("\n").find((l) => /\bdevin\b/.test(l)) || ""; };
  const writeLive = (free) => fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({ devin: { at: Date.now(), models: [{ id: "swe-2-flash", name: "SWE-2 Flash" }, { id: "swe-3-lite", name: "SWE-3 Lite" }], ...(free ? { free } : {}) } }));
  writeLive(null);
  let line = agents();
  assert.match(line, /^skip\s+devin\s+Devin's free models ended/, `no free model listed: off: ${line}`);
  writeLive(freeInListing("devin", LISTING));
  line = agents();
  assert.match(line, /^AVAILABLE\s+devin\b.*free model swe-3-lite-medium from its live list/, `a free live model: used and said: ${line}`);
}

// ---------------------------------------------------------------- the launch
// The real launch reader (devinPickProbedNow) reads the cached free list and
// the job is launched with `--model` set to the free live model. Run in a child
// so its fake HOME/XDG_STATE_HOME are set before constance-ctx loads.
{
  const st = path.join(root, "state2"), tabs = path.join(st, "omarchy/agent-usage-tabs");
  fs.mkdirSync(tabs, { recursive: true });
  fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({ devin: { at: Date.now(), models: [{ id: "swe-3-lite", name: "SWE-3 Lite" }], free: freeInListing("devin", LISTING) } }));
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
  const code = `
    const { jobLaunchOpts, devinPickProbedNow } = await import(${JSON.stringify(new URL("./constance-handouts.mjs", import.meta.url).href)});
    const { launchCommand } = await import(${JSON.stringify(new URL("./constance-agents.mjs", import.meta.url).href)});
    const o = jobLaunchOpts({ agent: "devin" }, () => devinPickProbedNow({ lastWorking: null }));
    console.log(JSON.stringify(launchCommand("devin", "p", o)));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8",
    env: { ...process.env, HOME: path.join(root, "home"), XDG_STATE_HOME: st, TMPDIR: path.join(root, "tmp") } });
  assert.equal(r.status, 0, r.stderr);
  const argv = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(argv[argv.indexOf("--model") + 1], "swe-3-lite-medium", `launch argv: ${argv.join(" ")}`);
}

console.log("free-models: ok");
