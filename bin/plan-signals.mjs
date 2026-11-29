// Plan signals: reads, READ-ONLY, the raw plan signals each agent already
// stores on disk (or that its collector already fetched) and shapes them for
// detectPlan(agentId, signals, catalog) in plan-detect.mjs — see that file's
// header for the exact signal keys. Nothing here guesses a plan: a missing
// file, an absent field or a parse error returns signals {} with a plain
// `missing` reason. No token is ever returned or logged except Codex's
// id_token, which is passed through untouched for detectPlan to decode.
//
//   readSignals(agentId, { home, readFile, data }) ->
//     { signals, source, missing }
//   detectAll(agentIds, { home, catalog, data, picks, readFile }) ->
//     { <agentId>: { ...detectPlan/applyPick result, source, missing } }
//
// `home` is the user's home folder (default os.homedir()); the collectors'
// own env overrides (CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME) are honoured
// the same way. `readFile` is injectable for tests (fs.readFileSync shape).
// `data` is the agent's record from data.json: used only for values that
// exist solely because a collector fetched them over the network (Antigravity's
// tier and quota pools via loadCodeAssist, Copilot's plan via the quota
// endpoint) — taken from data.plan when present, never invented.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectPlan, applyPick } from "./plan-detect.mjs";

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");

// readFile(path, "utf8") -> text, or { error }. ENOENT and other failures are
// reported, never thrown.
function readText(readFile, file) {
  try { return { text: String(readFile(file, "utf8")), error: "" }; }
  catch (e) { return { text: "", error: e && e.code === "ENOENT" ? "no such file" : String(e?.message || e) }; }
}

function parseJson(text) {
  try { const j = JSON.parse(text); return j && typeof j === "object" && !Array.isArray(j) ? j : null; }
  catch { return null; }
}

// The data.json fields every agent can honestly contribute: the display plan
// its collector already reported, and its limits (which feed detectPlan's
// `windows` list — titles like "Session"/"Weekly" normalise there).
function addData(signals, data) {
  const plan = str(data?.plan);
  if (plan) signals.plan = plan;
  if (Array.isArray(data?.limits) && data.limits.length) signals.limits = data.limits;
  return signals;
}

const fail = (source, missing) => ({ signals: {}, source, missing });

// ------------------------------------------------------------- per agent
// Each reader returns { signals, source, missing }. A file read/parse error
// returns signals {} — partial signals are never mixed with an error.

function claudeSignals(home, readFile, data) {
  // Same file collect.mjs reads: ~/.claude/.credentials.json (or
  // $CLAUDE_CONFIG_DIR), claudeAiOauth.subscriptionType / rateLimitTier.
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), ".credentials.json");
  const source = `${file} claudeAiOauth.subscriptionType/rateLimitTier`;
  const { text, error } = readText(readFile, file);
  if (error) return fail(source, `couldn't read ${file}: ${error}`);
  const j = parseJson(text);
  if (!j) return fail(source, `${file} isn't valid JSON`);
  const o = j.claudeAiOauth;
  if (!o || typeof o !== "object") return fail(source, `${file} has no claudeAiOauth object`);
  const signals = {};
  const st = str(o.subscriptionType), rt = str(o.rateLimitTier);
  if (st) signals.subscriptionType = st;
  if (rt) signals.rateLimitTier = rt;
  addData(signals, data);
  return { signals, source, missing: st || rt ? null : `${file} has no subscriptionType or rateLimitTier` };
}

function codexSignals(home, readFile, data) {
  // ~/.codex/auth.json (or $CODEX_HOME): tokens.id_token. The JWT is passed
  // through untouched — detectPlan decodes only its payload for the
  // chatgpt_plan_type claim; the token itself is never inspected here.
  const file = path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "auth.json");
  const source = `${file} tokens.id_token`;
  const { text, error } = readText(readFile, file);
  if (error) return fail(source, `couldn't read ${file}: ${error}`);
  const j = parseJson(text);
  if (!j) return fail(source, `${file} isn't valid JSON`);
  const token = str(j?.tokens?.id_token ?? j?.tokens?.idToken);
  const signals = {};
  if (token) signals.idToken = token;
  addData(signals, data);
  return { signals, source, missing: token ? null : `${file} has no tokens.id_token` };
}

function grokSignals(home, readFile, data) {
  // Same file grok.mjs reads: $GROK_HOME or ~/.grok/settings_cache.json —
  // its `payload` is a JSON *string* holding settings.subscription_tier_display.
  const dir = process.env.GROK_HOME || path.join(home, ".grok");
  const file = path.join(dir, "settings_cache.json");
  const source = `${file} payload.settings.subscription_tier_display`;
  const { text, error } = readText(readFile, file);
  if (error) return fail(source, `couldn't read ${file}: ${error}`);
  const j = parseJson(text);
  if (!j) return fail(source, `${file} isn't valid JSON`);
  const payload = typeof j.payload === "string" ? parseJson(j.payload) : (j.payload && typeof j.payload === "object" ? j.payload : null);
  if (!payload) return fail(source, `${file} has no usable payload`);
  const signals = { payload };
  addData(signals, data);
  return {
    signals, source,
    missing: str(payload?.settings?.subscription_tier_display) ? null : `${file} payload has no settings.subscription_tier_display`,
  };
}

function agySignals(home, readFile, data) {
  // agy.mjs gets paidTier/currentTier and the quota pools from Google's
  // loadCodeAssist/retrieveUserQuotaSummary over the network; nothing local
  // stores them, so the collector's own result in data.json is the only
  // honest source (data.plan is agy.mjs's tierOf output, data.limits its
  // parsed quota bars).
  const signals = addData({}, data);
  return {
    signals, source: "data.json record (plan/limits from agy.mjs's loadCodeAssist + retrieveUserQuotaSummary)",
    missing: str(data?.plan) ? null : "the agent's data.json record carries no plan (agy reports its tier only over the network)",
  };
}

function copilotSignals(home, readFile, data) {
  // copilot.mjs gets copilot_plan/access_type_sku from GitHub's quota endpoint
  // with `gh auth token`; nothing local stores the payload, so data.json's
  // record (plan already resolved by planOf, copilotFree flag) is the source.
  const signals = addData({}, data);
  if (data?.copilotFree === true) signals.accessTypeSku = "free";
  return {
    signals, source: "data.json record (plan from copilot.mjs's GitHub quota endpoint)",
    missing: str(data?.plan) || data?.copilotFree === true ? null : "the agent's data.json record carries no plan (copilot reports its plan only over the network)",
  };
}

const READERS = { claude: claudeSignals, codex: codexSignals, grok: grokSignals, antigravity: agySignals, copilot: copilotSignals };

// readSignals(agentId, { home, readFile, data }) -> { signals, source, missing }
export function readSignals(agentId, { home = os.homedir(), readFile = fs.readFileSync, data = null } = {}) {
  const id = String(agentId || "");
  const reader = READERS[id];
  if (!reader) return { signals: {}, source: "", missing: `no plan-signal reader for ${id || "?"}` };
  try { return reader(home, readFile, data); }
  catch (e) { return { signals: {}, source: "", missing: `reading ${id} plan signals failed: ${String(e?.message || e)}` }; }
}

// detectAll(agentIds, { home, catalog, data, picks, readFile }) ->
//   { <agentId>: { ...applyPick(detectPlan(...)) result, source, missing } }
// `data` may be data.json's agents array or a { id: record } / { agents: {...} }
// map; each agent's own record is picked out for readSignals.
export function detectAll(agentIds, { home = os.homedir(), catalog, data, picks, readFile = fs.readFileSync } = {}) {
  const record = (id) => {
    const pool = Array.isArray(data) ? data : (data && typeof data === "object" ? (Array.isArray(data.agents) ? data.agents : null) : null);
    if (pool) return pool.find((a) => a && a.id === id) || null;
    if (data && typeof data === "object") return data[id] || (data.agents && typeof data.agents === "object" ? data.agents[id] : null) || null;
    return null;
  };
  const out = {};
  for (const id of agentIds || []) {
    const r = readSignals(id, { home, readFile, data: record(id) });
    out[id] = { ...applyPick(detectPlan(id, r.signals, catalog), picks), source: r.source, missing: r.missing };
  }
  return out;
}
