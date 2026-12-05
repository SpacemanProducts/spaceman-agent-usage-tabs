// Force one agent's live model list to be re-fetched on the next collector
// run: expire its live-models.json entry, then run collect.mjs so the refresh
// happens now instead of waiting out the 6-hour cache.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { COMMANDS, liveModels } from "./live-models.mjs";
import { loadCatalog } from "./model-catalog.mjs";
import { markSeen } from "./models.mjs";
import { windowEndedSince } from "./free-models.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY_MS = 86400000;

function stateDir() {
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "omarchy", "agent-usage-tabs");
}

// Marks cache[agentId].at = 0 so liveModels() treats the entry as stale while
// keeping its models list (the last-good fallback). Never touches other
// entries, creates nothing when the file is missing, and returns an error
// string instead of throwing on unreadable JSON. Returns null on success.
export function expireLive(dir, agentId) {
  const file = path.join(dir, "live-models.json");
  let cache;
  try {
    cache = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    return e && e instanceof SyntaxError ? `live-models.json is not valid JSON: ${e.message}` : `could not read live-models.json: ${e.message}`;
  }
  if (!cache || typeof cache !== "object") return "live-models.json is not valid JSON: top level is not an object";
  const entry = cache[agentId];
  if (!entry || typeof entry !== "object") return null;
  entry.at = 0;
  try {
    fs.writeFileSync(file, JSON.stringify(cache));
  } catch (e) {
    return `could not write live-models.json: ${e.message}`;
  }
  return null;
}

// The live ids the collector just cached for the agent — exactly the list the
// panel's Models section will show. Read straight from the file (never calls
// liveModels(), so no extra CLI spawn); [] on any problem.
export function cachedLiveIds(dir, agentId) {
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(dir, "live-models.json"), "utf8"));
    const ms = cache && cache[agentId] ? cache[agentId].models : null;
    return Array.isArray(ms) ? ms.map((m) => m && m.id).filter((x) => typeof x === "string" && x) : [];
  } catch { return []; }
}

export function runCollect(args, { spawn = spawnSync } = {}) {
  const r = spawn(process.execPath, [path.join(HERE, "collect.mjs"), ...args], { stdio: "inherit" });
  return r.status == null ? 1 : r.status;
}

// ---- automatic refresh triggers -------------------------------------------
// The 6-hour cache exists so a 5-minute collector never spawns six CLIs, but
// two events make a fresh-enough list wrong: a worker run whose output says
// the agent rejected the model it was given, and a catalog removal date that
// passed after the cached list was fetched. refreshModels() is what the job
// runner calls (with the run's output, or "" when there is none); it forces
// one liveModels() refetch — bypassing the TTL — only when one of those fired.

// A run's output reporting the model was refused: the CLI says the model id
// or name is unknown, invalid, unsupported, not available, removed or
// retired. Two tiers on purpose:
//  - STRONG wording ("unknown model", "model X has been removed", "selected
//    model ... may not exist") matches bare;
//  - softer wording ("not available", "does not exist", "not found") only
//    counts on a line that also reads like an error, and a "model <name>"
//    mention only counts when the name looks like an id (quoted, or carrying
//    a digit/dash/dot) — so ordinary prose a worker might write about models
//    ("this model does not exist in the dataset") never triggers a refetch.
// A false positive costs one `agy models`-style call, never a wrong answer.
const STRONG_RES = [
  /\b(?:unknown|invalid|unsupported|unrecognized|unavailable|nonexistent|no such|obsolete)\s+models?\b/i,
  /\bmodels?\b[^\n]{0,60}?\b(?:has been|is|was|got|been)?\s*(?:removed|retired|deprecated|discontinued|sunset)\b/i,
  /\bmodels?\b[^\n]{0,60}?\bno longer (?:available|supported|offered|listed)\b/i,
  /\bselected model\b[^\n]{0,200}?(?:may not exist|may not have access)/i,
  /\bmodels?\s+(?:"[^"\n]{1,80}"|'[^'\n]{1,80}'|[\w][\w./-]*[\d._/-][\w./-]*)\s+(?:is\s+|was\s+)?(?:not available|unavailable|unknown|invalid|unsupported|does not exist|has been removed|is deprecated|is retired)\b/i,
];
const WEAK_RES = [
  /\bmodels?\b[^\n]{0,60}?\b(?:not available|unavailable|does not exist|not found|may not exist|may not have access|unknown)\b/i,
  /\b(?:not available|unavailable|does not exist|not found|may not exist|unknown)\b[^\n]{0,60}?\bmodels?\b/i,
];
const ERROR_RE = /\b(?:error|err|fatal|failed|failure|exit(?:ed| code)?|denied|refused|cannot|can't|could not|unable|issue)\b/i;

export function modelRejected(report) {
  const text = String(report ?? "");
  if (STRONG_RES.some((re) => re.test(text))) return true;
  return text.split("\n").some((line) => WEAK_RES.some((re) => re.test(line)) && ERROR_RE.test(line));
}

const toMs = (now) => {
  if (now == null) return Date.now();
  if (now instanceof Date) return now.getTime();
  if (typeof now === "string") return Date.parse(now);
  const n = Number(now);
  return Number.isFinite(n) ? n : Date.now();
};

// True when the catalog knows a removal date for this agent that has fully
// passed (strictly before today, UTC — the same "past" test rankModels uses)
// AND the cached list was fetched before the end of that removal day, so it
// may still carry the removed model. `lastRefreshAt` is the cache entry's `at`
// in ms (0/absent counts as "long ago"). `catalog` is a loadCatalog() result;
// anything without agents[agentId].models simply has no known removals.
export function removalPassed(agentId, { catalog, lastRefreshAt = 0, now = Date.now() } = {}) {
  const models = catalog?.agents?.[agentId]?.models;
  if (!Array.isArray(models)) return false;
  const t = toMs(now);
  const today = Date.parse(`${new Date(t).toISOString().slice(0, 10)}T00:00:00Z`);
  for (const m of models) {
    const r = m && typeof m.removal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.removal) ? m.removal : null;
    if (!r) continue;
    const day = Date.parse(`${r}T00:00:00Z`);
    if (Number.isFinite(day) && day + DAY_MS <= today && (lastRefreshAt || 0) < day + DAY_MS) return true;
  }
  return false;
}

// The job runner's entry point: call after a worker run finishes (pass the
// run's log tail as `report`; "" is fine — the removal check needs no text).
// Returns {agent, due, why, models}: due=true means the 6-hour cache was
// bypassed and the agent's CLI ran now; models is the fresh list, or the last
// good one when the forced fetch failed. due=false means nothing happened and
// the cache was left alone. `catalog` defaults to the repo's model-catalog.json.
export function refreshModels(agentId, { report = "", env = process.env, stateDir: sd, now = Date.now(), run, catalog } = {}) {
  if (!COMMANDS[agentId]) return { agent: agentId, due: false, why: `no live model list for ${agentId}`, models: null };
  const dir = sd || stateDir();
  const rejected = modelRejected(report);
  let lastAt = 0;
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(dir, "live-models.json"), "utf8"));
    const at = cache?.[agentId]?.at;
    if (Number.isFinite(at)) lastAt = at;
  } catch {}
  const cat = catalog === undefined ? loadCatalog() : catalog;
  const removed = !rejected && removalPassed(agentId, { catalog: cat, lastRefreshAt: lastAt, now });
  // A free window that ended after the last fetch: the agent may list a new free model.
  const ended = !rejected && !removed && windowEndedSince(cat, agentId, lastAt, toMs(now));
  if (!rejected && !removed && !ended) return { agent: agentId, due: false, why: "model list still fresh", models: null };
  const why = rejected ? "a run reported the model was rejected" : removed ? "a catalog removal date passed since the last refresh" : "a free model window ended since the last refresh";
  try {
    const models = liveModels(agentId, { env, stateDir: dir, now, run, force: true });
    return { agent: agentId, due: true, why, models };
  } catch (e) {
    return { agent: agentId, due: true, why, models: null, error: e && e.message ? e.message : String(e) };
  }
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [agentId, ...rest] = process.argv.slice(2);
  if (!agentId || !COMMANDS[agentId]) {
    if (agentId) console.log(`No live model list for ${agentId}.`);
    process.exit(0);
  }
  // `refresh-models.mjs <agent> --check [--report <text> | --report-file <path>]
  // [--catalog <file>]`: the automatic trigger — refetches only when the report
  // rejects the model or a removal date passed since the last refresh.
  if (rest.includes("--check")) {
    let report = argValue(rest, "--report") || "";
    const rf = argValue(rest, "--report-file");
    if (!report && rf) {
      try { report = fs.readFileSync(rf, "utf8"); }
      catch (e) { console.log(`could not read ${rf}: ${e.message}`); process.exit(1); }
    }
    const cf = argValue(rest, "--catalog");
    const r = refreshModels(agentId, { report, catalog: cf ? loadCatalog(cf) : undefined });
    console.log(r.due ? `Refreshed ${agentId} live models: ${r.why}.` : `${agentId} live models are still fresh.`);
    process.exit(0);
  }
  const err = expireLive(stateDir(), agentId);
  if (err) console.log(err);
  const status = runCollect(rest);
  // The user pressed Refresh: whatever live list the collector just cached is
  // what the panel now shows, so those ids count as seen and the "new models"
  // notice clears (the models stay as normal rows). Only on a clean collect —
  // a failed run leaves the notice up. The automatic --check path above does
  // NOT mark seen: the user never asked for a refresh there.
  if (status === 0) {
    const dir = stateDir();
    const seenErr = markSeen(agentId, cachedLiveIds(dir, agentId), { stateDir: dir });
    if (seenErr) console.log(seenErr);
  }
  process.exit(status);
}
