#!/usr/bin/env node
// Cook Meter collector (plugin id spaceman.agent-usage-tabs). Writes ONE file, data.json, in this plugin's own
// state directory. Nothing here reads or writes another plugin's files.
//   claude        -> Anthropic OAuth usage endpoint + ~/.claude transcripts
//   grok          -> bin/grok.mjs, from the Grok CLI login (~/.grok/auth.json)
//   antigravity   -> bin/agy.mjs, from the local agy login (keyring/token file)
//   everything else -> Omarchy's own `omarchy-agent-usage-<id>` collectors,
//                    refreshed via `omarchy-agent-usage-update`, then read back.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cursorWall } from "./cursor-wall.mjs";
import { spawn, spawnSync } from "node:child_process";
import { parseClaudeLimits, parseClaudeResets } from "./claude-limits.mjs";
import { applyResets, resetNotice, resetNotifyArgs, resetAssets } from "./reset-celebration.mjs";
import { fetchResets, corroborate } from "./agy-resets.mjs";
import { playSound } from "./play-sound.mjs";
import { planLimitsOnly } from "./plan-limits.mjs";
import { codexResets } from "./codex-resets.mjs";
import { planAlerts, markFired, alertText, planHandoffTriggers, markHandoffFired } from "./alert-state.mjs";
import { buildModels, loadSeen } from "./models.mjs";
import { expireResets, anyPassed } from "./expire-resets.mjs";
import { agyLastDays } from "./agy-days.mjs";
import { friendlyModels } from "./model-names.mjs";
import { liveModels } from "./live-models.mjs";
import { planInfo } from "./plan-info.mjs";
import { makeInstalledCheck, agentCli } from "./installed.mjs";
import { refreshTargets } from "./refresh-targets.mjs";
import { grokWalls } from "./grok-account-walls.mjs";
import { planLoginNotices, planInstallNotices } from "./login-watch.mjs";
import { buildAccounts } from "./accounts.mjs";
import { loadCatalog, tabNote } from "./catalog.mjs";
import { readAmpUsage } from "./amp-usage.mjs";
import { maybeWriteHandoff } from "./handoff.mjs";
import { createDiagnostics, checkAgentData } from "./diagnostics.mjs";
import { immediateResetKind, surpriseStateFile, writeSurpriseState } from "./antigravity-surprise.mjs";
import { loadHistory, saveHistory, recordDay, agentSeries } from "./usage-history.mjs";
import { weeklySummary } from "./weekly-summary.mjs";
import { readOpencodeUsage } from "./opencode-usage.mjs";
import { readKimiUsage } from "./kimi-usage.mjs";
import { readQwenUsage } from "./qwen-usage.mjs";
import { readDshUsage } from "./dsh-usage.mjs";
import { readMcodeUsage } from "./mcode-usage.mjs";
import { readKiloUsage } from "./kilo-usage.mjs";
import { readFreebuffUsage } from "./freebuff-usage.mjs";
import { resolveLogin as resolveClaudeLogin, LOGIN_EXPIRED_STATUS } from "./claude-login.mjs";
import { noteReading as noteClaudeReading, readingState as claudeReadingState } from "./claude-login-log.mjs";
import { detectAll } from "./plan-signals.mjs";
import { needsRecheck, applyPick } from "./plan-detect.mjs";
import { loadCatalog as loadModelCatalog } from "./model-catalog.mjs";
import { modelsNote } from "./models-note.mjs";

const HOME = os.homedir();
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(HOME, ".local/state"), "omarchy");
const OUT_DIR = path.join(STATE, "agent-usage-tabs");
const OUT = path.join(OUT_DIR, "data.json");
const diag = createDiagnostics({ logFile: path.join(OUT_DIR, "collector.log"), stateFile: path.join(OUT_DIR, "diag-state.json") });
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "manifest.json"), "utf8")).version || ""; } catch { return ""; } })();
const BUILTIN_DIR = path.join(STATE, "agents/usage");
// PATH for spawned collectors: the caller's PATH plus the user's own bin dirs.
// /usr/local/bin and /usr/bin are always appended, so a short PATH still finds
// node and the agent CLIs. Tests set CONSTANCE_NO_SYSTEM_PATH=1 so a stub-only
// PATH never resolves the real CLIs there (opencode in /usr/bin can hang a run).
export function pathDirs(env = process.env) {
  const home = env.HOME || os.homedir();
  const dirs = String(env.PATH || "").split(":").filter(Boolean);
  const own = [`${home}/.local/bin`, `${home}/.local/share/mise/shims`];
  const stubOnly = env.CONSTANCE_NO_SYSTEM_PATH === "1" && dirs.length > 0;
  return [...dirs, ...own, ...(stubOnly ? [] : ["/usr/local/bin", "/usr/bin"])];
}
const PATH_DIRS = pathDirs();
const ENV = { ...process.env, PATH: PATH_DIRS.join(":") };
// SWE-2 Flash is free on self-serve Devin plans until this moment; the Devin tab says so while it lasts.
const DEVIN_FLASH_FREE_UNTIL = Date.UTC(2026, 11, 4, 18, 0);

// Display order is the order you asked for.
const AGENTS = [
  { id: "claude", name: "Claude Code", bins: ["claude"] },
  { id: "antigravity", name: "Antigravity", bins: ["agy", "antigravity"], builtin: "agy" },
  { id: "grok", name: "Grok", bins: ["grok"], builtin: "grok" },
  { id: "codex", name: "Codex", bins: ["codex"], builtin: "codex" },
  { id: "copilot", name: "Copilot", bins: ["copilot"], builtin: "copilot" },
  { id: "cursor", name: "Cursor Agent", bins: ["cursor-agent"], builtin: "cursor" },
  { id: "opencode", name: "OpenCode", bins: ["opencode"], builtin: "opencode" },
  { id: "kimi", name: "Kimi", bins: ["kimi"], builtin: "kimi" },
  { id: "kiro", name: "Kiro", bins: ["kiro-cli"] },
  { id: "devin", name: "Devin", bins: ["devin"], builtin: "devin" },
  { id: "amp", name: "Amp", bins: ["amp"] },
  { id: "kilo", name: "Kilo Code", bins: ["kilo"] },
  { id: "freebuff", name: "Freebuff", bins: ["freebuff"] },
];

// The catalog agents (agents-catalog.json) get a tab too, found by their binaries, with a note for how they report usage.
const CATALOG = loadCatalog();
for (const c of CATALOG.agents) AGENTS.push({ id: c.id, name: c.name, bins: c.bins, builtin: c.builtin, catalog: c });

const isInstalled = makeInstalledCheck({ dirs: PATH_DIRS, env: ENV });

const clamp01 = (n) => Math.max(0, Math.min(1, n));
// Only a real ISO timestamp survives into data.json: anything else (a number,
// a junk string) would leak through raw or be misread by Date.parse downstream.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const isoOrEmpty = (v) => (typeof v === "string" && ISO_TIME.test(v) && Number.isFinite(Date.parse(v)) ? v : "");
const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const lastDays = (n) => Array.from({ length: n }, (_, i) => localDate(Date.now() - (n - 1 - i) * 86400000));
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };

function titleFor(text, seconds) {
  const t = String(text || "").toLowerCase();
  if (seconds) {
    if (seconds >= 25 * 86400) return "Monthly";
    if (seconds >= 6 * 86400) return "Weekly";
    return "Session";
  }
  const h = t.match(/(\d+)\s*-?\s*h(?:our)?\b/);
  if (h) { const hrs = +h[1]; return hrs >= 600 ? "Monthly" : hrs >= 140 ? "Weekly" : "Session"; }
  if (/month|30-day/.test(t)) return "Monthly";
  if (/week|7-day|seven/.test(t)) return "Weekly";
  if (/session|5-hour|5h|hour|\d+\s*m\b/.test(t)) return "Session";
  return String(text || "Limit");
}

function modelRows(usageByModel) {
  return Object.entries(usageByModel || {}).map(([name, b]) => {
    const input = +(b?.inputTokens) || 0, output = +(b?.outputTokens) || 0;
    const cacheRead = +(b?.cacheReadInputTokens) || 0, cacheWrite = +(b?.cacheCreationInputTokens) || 0;
    return { name, input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite };
  }).sort((a, b) => b.total - a.total);
}

function daysFrom(map) { return lastDays(7).map((date) => ({ date, tokens: map[date] || 0 })); }

// ------------------------------------------------- Kilo Code and Freebuff
// Both keep local usage but report no plan-limit percentages, so their tabs
// stay gray: the reader's numbers become the one calm status line (the same
// place Amp's token total goes) plus a plain "can't read" note — never
// meters. Pure so the collector and its test share one mapping.
const fmtCount = (n) => {
  n = Number(n) || 0;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
};
const fmtMoney = (c) => (c >= 0.01 ? `$${c.toFixed(2)}` : c > 0 ? `$${c.toFixed(3)}` : "");
const kiloBucket = (b = {}) => [
  `${fmtCount(b.tokens)} tokens`,
  b.requests === null || b.requests === undefined ? "" : `${b.requests} request${b.requests === 1 ? "" : "s"}`,
  fmtMoney(b.cost),
].filter(Boolean).join(" · ");
const freebuffBucket = (b = {}) => [
  `${b.chats || 0} chat${b.chats === 1 ? "" : "s"}`,
  b.credits === null || b.credits === undefined ? "" : `${+Number(b.credits).toFixed(2)} credits`,
  b.tokens === null || b.tokens === undefined ? "" : `${fmtCount(b.tokens)} tokens`,
].filter(Boolean).join(" · ");
export function localUsageFields(id, u) {
  const out = { status: "", cantRead: "" };
  if (id === "kilo") out.cantRead = "Can't read: Kilo's plan limits or reset windows — its local database (kilo.db) records usage only.";
  else if (id === "freebuff") out.cantRead = "Can't read: Freebuff's plan limits or reset windows — they are cloud-only; its local run state records usage only.";
  else return out;
  if (!u || u.available !== true) { out.status = String(u?.status || "local data not available"); return out; }
  const line = id === "kilo"
    ? `Today: ${kiloBucket(u.today)} · last 24h: ${kiloBucket(u.last24h)}`
    : `Today: ${freebuffBucket(u.today)} · last 24h: ${freebuffBucket(u.last24h)}`;
  out.status = line;
  return out;
}

// ------------------------------------------------------------------ Claude
function claudeTranscripts() {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), "projects");
  const byModel = {}, byDay = {}, seen = new Set();
  const cutoff = Date.now() - 8 * 86400000;
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) {
        try { if (fs.statSync(p).mtimeMs < cutoff) continue; } catch { continue; }
        for (const line of fs.readFileSync(p, "utf8").split("\n")) {
          if (!line.includes('"usage"')) continue;
          let d; try { d = JSON.parse(line); } catch { continue; }
          const m = d.message, u = m?.usage;
          if (!u || !d.timestamp) continue;
          const key = `${m.id}:${d.requestId}`;
          if (seen.has(key)) continue; seen.add(key);
          const ms = Date.parse(d.timestamp);
          if (!(ms >= cutoff)) continue;
          const model = m.model || "unknown";
          if (model === "<synthetic>") continue;
          const b = (byModel[model] ||= { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
          b.inputTokens += u.input_tokens || 0; b.outputTokens += u.output_tokens || 0;
          b.cacheReadInputTokens += u.cache_read_input_tokens || 0; b.cacheCreationInputTokens += u.cache_creation_input_tokens || 0;
          const total = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          const day = localDate(ms); byDay[day] = (byDay[day] || 0) + total;
        }
      }
    }
  };
  walk(root);
  return { byModel, byDay };
}

const CLAUDE_MIN_INTERVAL_MS = 5 * 60 * 1000;
// The Claude login is claude's own. We only read .credentials.json; when its
// expiresAt has passed and the reading is stale we let the CLI renew it by
// running the smallest headless call (`claude auth status` only reports and
// `auth login` is interactive; `--max-turns` does not exist). Throttled to
// once per 10 minutes via a stamp file in the collector's state dir.
const CLAUDE_CREDS = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), ".credentials.json");
const CLAUDE_RENEW_FILE = path.join(OUT_DIR, "claude-login.json");
const CLAUDE_ATTEMPT_RESULTS = new Set(["renewed", "still-expired", "failed", "no-cli"]);
const readRenewFile = () => {
  try { const j = JSON.parse(fs.readFileSync(CLAUDE_RENEW_FILE, "utf8")); return j && typeof j === "object" ? j : null; } catch { return null; }
};
// The throttle is measured from the last real attempt, not from the last
// decision: fresh/no-login records carry the previous attempt forward as
// lastAttempt, and cooldown records point at it too.
const claudeRenewState = {
  get() {
    const j = readRenewFile();
    if (!j) return 0;
    if (j.result === "cooldown" || j.result === "fresh" || j.result === "no-login")
      return Number(j.lastAttempt?.at) || 0;
    return Number(j.at) || 0; // attempt outcomes, and bare in-flight stamps
  },
  set(ms) { try { fs.mkdirSync(OUT_DIR, { recursive: true }); fs.writeFileSync(CLAUDE_RENEW_FILE, JSON.stringify({ at: ms })); } catch {} },
};
// Every renewal decision is recorded as {at, result, detail} (plus lastAttempt
// when an earlier attempt is still the most recent one) so doctor and the
// panel can read the outcome; credentials themselves stay read-only.
function recordLoginRenew(result, detail = "") {
  const prev = readRenewFile();
  const lastAttempt = prev && (CLAUDE_ATTEMPT_RESULTS.has(prev.result)
    ? { at: prev.at, result: prev.result, detail: prev.detail || "" }
    : prev.lastAttempt || null);
  const rec = { at: Date.now(), result, detail: String(detail || "").slice(0, 200) };
  if (lastAttempt) rec.lastAttempt = lastAttempt;
  try { fs.mkdirSync(OUT_DIR, { recursive: true }); fs.writeFileSync(CLAUDE_RENEW_FILE, JSON.stringify(rec)); } catch {}
  return rec;
}
function kickClaudeLogin() {
  const env = { ...ENV };
  delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
  const r = spawnSync("claude", ["-p", "ok", "--model", "haiku"], { env, stdio: "ignore", timeout: 45000 });
  if (r.error) {
    if (r.error.code === "ENOENT") return { ok: false, noCli: true, detail: "claude is not on PATH" };
    const msg = String(r.error.message || r.error);
    return { ok: false, detail: /timed out/i.test(msg) ? "claude run timed out" : msg.slice(0, 120) };
  }
  if (r.status !== 0) return { ok: false, detail: r.signal ? `claude killed by ${r.signal}` : `claude exited ${r.status}` };
  return { ok: true };
}
const readClaudeOAuth = () => {
  const c = readJson(CLAUDE_CREDS())?.claudeAiOauth;
  return c?.accessToken ? { accessToken: c.accessToken, expiresMs: Number(c.expiresAt) } : null;
};
async function claudeLimits(previous) {
  // Anthropic rate-limits this endpoint; panel opens must not each hit it.
  // (A cached window whose reset time has passed is stale: fetch again.)
  if (previous?.limitsFetchedAt && Date.now() - previous.limitsFetchedAt < CLAUDE_MIN_INTERVAL_MS && (previous.limits || []).length && !anyPassed(previous.limits))
    return { limits: previous.limits, plan: previous.plan || "", resets: previous.resets || null, status: "", fetchedAt: previous.limitsFetchedAt, loginRenew: readRenewFile(), cached: true };
  let creds = readJson(CLAUDE_CREDS())?.claudeAiOauth;
  let loginRenew = null;
  if (!creds?.accessToken) {
    const resolved = resolveClaudeLogin({ read: readClaudeOAuth, kick: kickClaudeLogin, state: claudeRenewState });
    loginRenew = recordLoginRenew(resolved.result || "no-login",
      fs.existsSync(CLAUDE_CREDS()) ? "credentials file has no access token" : "no .credentials.json");
    return { status: "Not signed in — run `claude` to log in.", loginRenew };
  }
  if (creds.expiresAt && creds.expiresAt < Date.now()) {
    const resolved = resolveClaudeLogin({ read: readClaudeOAuth, kick: kickClaudeLogin, state: claudeRenewState });
    creds = readJson(CLAUDE_CREDS())?.claudeAiOauth;
    loginRenew = recordLoginRenew(resolved.result || "failed",
      resolved.detail || (resolved.result === "cooldown" ? "last attempt under 10 minutes ago" : ""));
    if (resolved.expired || !creds?.accessToken || (creds.expiresAt && creds.expiresAt < Date.now()))
      return { ...stale(previous), loginExpired: true, status: LOGIN_EXPIRED_STATUS, loginRenew };
  } else {
    loginRenew = recordLoginRenew("fresh");
  }
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: { Authorization: `Bearer ${creds.accessToken}`, "anthropic-beta": "oauth-2025-04-20", "User-Agent": "agent-usage-tabs" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      if (res.status !== 429) diag.add("claude", `usage endpoint returned HTTP ${res.status}`, { status: res.status });
      return { ...stale(previous), status: res.status === 429 ? "Rate limited — showing last known limits." : `Limits unavailable (HTTP ${res.status}).`, loginRenew };
    }
    let j;
    try { j = await res.json(); } catch (e) { diag.add("claude", "usage response was not valid JSON", { error: String(e.message || e) }); return { ...stale(previous), status: "Limits unavailable.", loginRenew }; }
    const limits = parseClaudeLimits(j);
    if (!limits.length) diag.add("claude", "usage response had no session or weekly window", { keys: Object.keys(j || {}).slice(0, 20) });
    const plan = creds.subscriptionType ? creds.subscriptionType[0].toUpperCase() + creds.subscriptionType.slice(1) : "";
    return { limits, plan, resets: parseClaudeResets(j), status: limits.length ? "" : "Limits unavailable.", fetchedAt: limits.length ? Date.now() : 0, loginRenew };
  } catch (e) { return { ...stale(previous), status: "Limits unavailable (network).", loginRenew }; }
}
const stale = (prev) => (prev ? { limits: prev.limits || [], plan: prev.plan || "", resets: prev.resets || null, fetchedAt: prev.limitsFetchedAt || 0 } : {});

// ------------------------------------------- own scripts: grok.mjs, agy.mjs
const HERE = path.dirname(new URL(import.meta.url).pathname);
function ownScript(name, agentId = name, extraEnv = {}) {
  const r = spawnSync("node", [path.join(HERE, `${name}.mjs`)], { encoding: "utf8", env: { ...ENV, ...extraEnv }, timeout: 45000 });
  const bad = (msg) => { diag.add(agentId, `${name} collector: ${msg}`, { stdout: String(r.stdout || "").slice(0, 200), stderr: String(r.stderr || "").slice(0, 200), exit: r.status }); return { status: `${name} collector ${msg}.` }; };
  try { return JSON.parse(r.stdout || "null") || bad("gave no output"); }
  catch { return bad("gave invalid output"); }
}

// -------------------------------------------------- Omarchy built-in records
function refreshBuiltins(ids) {
  if (ids.length) spawnSync("omarchy-agent-usage-update", ids, { env: ENV, timeout: 90000, stdio: "ignore" });
}
function fromBuiltin(id, agentId = id) {
  const file = path.join(BUILTIN_DIR, `${id}.json`);
  const r = readJson(file);
  if (!r) { if (fs.existsSync(file)) diag.add(agentId, "Omarchy's usage record exists but isn't readable JSON", { file }); return null; }
  if (!Array.isArray(r.limits ?? [])) diag.add(agentId, "Omarchy's usage record has limits that aren't a list", { type: typeof r.limits });
  if (r.recentDays != null && !Array.isArray(r.recentDays)) diag.add(agentId, "Omarchy's usage record has recentDays that aren't a list", { type: typeof r.recentDays });
  // Wrong-typed fields count as missing: a record that parses but carries no
  // real numbers must not fabricate a zero-usage week.
  const byDay = {};
  if (Array.isArray(r.recentDays)) {
    for (const d of r.recentDays) {
      if (d && typeof d === "object" && typeof d.date === "string") byDay[d.date] = +d.messageCount || 0;
    }
  }
  const week = lastDays(7);
  const modelUsage = r.modelUsage && typeof r.modelUsage === "object" && !Array.isArray(r.modelUsage) ? r.modelUsage : null;
  const usageText = typeof r.usageStatusText === "string" ? r.usageStatusText : "";
  const authText = typeof r.authHelpText === "string" ? r.authHelpText : "";
  return {
    plan: r.tierLabel || "",
    limits: (Array.isArray(r.limits) ? r.limits : []).filter((l) => l && typeof l === "object" && Number(l.percent) >= 0)
      .map((l) => ({ title: l.title || titleFor(l.label), percent: clamp01(Number(l.percent)), resetsAt: isoOrEmpty(l.resetsAt) })),
    models: modelRows(modelUsage), modelScope: "all time",
    days: week.some((date) => date in byDay) ? daysFrom(byDay) : [],
    resets: codexResets(r),
    signedIn: r.ready === true,
    status: r.ready === false ? (usageText || authText) : "",
    note: usageText,
  };
}

// models.json sits beside the plugin and is meant to be edited by hand.
let _modelsConfig;
function modelsConfig() {
  if (_modelsConfig === undefined) _modelsConfig = readJson(path.join(HERE, "..", "models.json"));
  return _modelsConfig;
}

// -------------------------------------------------------------------- main
const prev = readJson(OUT);
const prevAgent = (id) => prev?.agents?.find((a) => a.id === id);
const installedIds = new Set(AGENTS.filter((a) => isInstalled(a.bins)).map((a) => a.id));
const installed = AGENTS.filter((a) => installedIds.has(a.id));
// Claude joins the refresh only once extra accounts exist: its Omarchy record
// then carries every account's limits (bin/refresh-targets.mjs).
refreshBuiltins(refreshTargets([...new Set(installed.map((a) => a.builtin).filter(Boolean))], path.join(STATE, "agents", "accounts")));

// The models-panel freshness note (bin/models-note.mjs): the model catalog and each
// agent's last live-models check time are read once per run. A missing or bad file
// just means no note — never a failed collect.
const modelCatalog = (() => { try { return loadModelCatalog(); } catch { return null; } })();
const liveCache = readJson(path.join(OUT_DIR, "live-models.json")) || {};
const now = Date.now();

const agents = [];
for (const a of AGENTS) {
  // Every agent is emitted so the panel can offer a "show uninstalled agents"
  // switch; an agent that isn't installed is never run or queried.
  if (!installedIds.has(a.id)) {
    agents.push({ id: a.id, name: a.name, installed: false, plan: "", status: "Not installed", limits: [], models: [], modelScope: "", days: [], today: 0 });
    continue;
  }
  const out = { id: a.id, name: a.name, installed: true, cli: agentCli(a.bins, isInstalled), plan: "", status: "", limits: [], models: [], modelScope: "", days: [] };
  if (a.id === "claude") {
    const { byModel, byDay } = claudeTranscripts();
    const lim = await claudeLimits(prevAgent("claude"));
    // The login monitor (bin/claude-login-log.mjs): state changes and renewal attempts, for doctor.
    try { noteClaudeReading(OUT_DIR, { state: claudeReadingState(lim), detail: lim.status || "", renew: lim.loginRenew || null }); } catch {}
    Object.assign(out, { plan: lim.plan || "", limits: lim.limits || [], status: lim.status || "", models: modelRows(byModel), modelScope: "last 7 days", days: daysFrom(byDay), limitsFetchedAt: lim.fetchedAt || 0, resets: lim.resets || null, loginExpired: lim.loginExpired === true, loginRenew: lim.loginRenew || null,
      signedIn: fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), ".credentials.json")) });
    // Used here but no plan login we can read (an API-key login, or credentials kept elsewhere): say that, not "not signed in".
    if (!out.limits.length && /^Not signed in/.test(out.status) && Object.keys(byModel).length)
      out.status = "In use, but no Claude plan login found to read limits (API-key logins have none).";
    // Showing last-known limits that couldn't be refreshed: not current, so not green.
    if (out.limits.length && !(lim.fetchedAt > Date.now() - 15 * 60 * 1000))
      out.unsure = lim.fetchedAt ? `Last reading from ${new Date(lim.fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}; couldn't refresh.` : "Couldn't confirm this reading is current.";
  } else if (a.catalog && !a.builtin) {
    // No Omarchy usage record: say how this agent reports usage (from the catalog) instead of showing meters.
    Object.assign(out, { usageType: a.catalog.usageType, planNote: tabNote(a.catalog, CATALOG.types), signedIn: null, catalog: true });
  } else {
    const local = a.builtin ? fromBuiltin(a.builtin, a.id) : null;
    if (local) Object.assign(out, local, { status: "" });
    if (a.id === "copilot") {
      const cp = ownScript("copilot", "copilot");
      if (cp.limits?.length) out.limits = cp.limits;
      if (cp.plan) out.plan = cp.plan;
      if (cp.status) out.status = cp.status;
      if (cp.free) out.copilotFree = true;
      out.signedIn = !!cp.plan;
    } else if (a.id === "grok" || a.id === "antigravity") {
      const sq = ownScript(a.id === "grok" ? "grok" : "agy", a.id);
      out.limits = sq.limits || []; if (sq.plan) out.plan = sq.plan; out.status = sq.status || ""; if (sq.unsure) out.unsure = sq.unsure;
      out.signedIn = !String(sq.status || "").startsWith("Not signed in");
      // Grok's free-cap wall is per home: check every registered account's own
      // GROK_HOME, and pin the seated account's wall to its account entry too.
      if (a.id === "grok") {
        const reg = readJson(path.join(STATE, "agents", "accounts", "grok.json"));
        const walls = grokWalls(reg, {
          primaryHome: process.env.GROK_HOME || path.join(HOME, ".grok"), homeDir: HOME,
          run: (home) => ownScript("grok", "grok", { GROK_HOME: home }),
        });
        const seated = (reg?.accounts || []).find((x) => x && x.active)?.id || reg?.active;
        const own = (sq.limits || []).filter((l) => l && l.cap === true);
        if (own.length && seated) (walls[seated] = walls[seated] || []).push(...own);
        if (Object.keys(walls).length) out.accountWalls = walls;
      }
      // Quota failed but local stats exist: the one-line status still says why.
    } else if (!local) {
      out.status = a.builtin ? "No usage recorded yet." : "No usage data source for this agent yet.";
    } else if (local.status) out.status = local.status;
  }
  // Plan / free-tier notes: only what each tool reports; text comes from models.json.
  const onUnexpected = (msg, details) => diag.add(a.id, msg, details);
  // The model catalog lets liveModels refetch once a free window ended since the last fetch.
  const modelCat = modelCatalog && !modelCatalog.error ? modelCatalog : null;
  const live = liveModels(a.id, { env: ENV, stateDir: OUT_DIR, onUnexpected, catalog: modelCat });
  const plans = modelsConfig()?.plans || {};
  if (a.id === "copilot" && out.copilotFree && plans.copilot?.freeNote) out.planNote = plans.copilot.freeNote;
  if (a.id === "devin" && /free/i.test(String(out.plan || "")) && Date.now() < DEVIN_FLASH_FREE_UNTIL && plans.devin?.freeNote) out.planNote = plans.devin.freeNote;
  if (a.id === "amp") {
    const m = planInfo("amp", { env: ENV, stateDir: OUT_DIR, onUnexpected });
    out.signedIn = !!m;
    if (m) { if (m.note) out.planNote = m.note; out.status = ""; const u = readAmpUsage({ env: ENV }); if (u.status) out.status = u.status; }   // `amp usage --details`: the token total only
  }
  // Kilo and Freebuff: local usage readers, no plan-limit percentages — the
  // calm usage line and the "can't read" note, never meters.
  if (a.id === "kilo" || a.id === "freebuff") {
    const u = a.id === "kilo" ? readKiloUsage({ home: HOME, env: ENV }) : readFreebuffUsage({ home: HOME, env: ENV });
    Object.assign(out, localUsageFields(a.id, u));
  }
  if (a.id === "opencode") out.signedIn = null; // free models need no login
  if (a.id === "opencode" && (live || []).some((m) => /free/i.test(m.id)) && plans.opencode?.freeNote) out.planNote = plans.opencode.freeNote;
  delete out.copilotFree;
  // A plain line saying what this tab cannot read, shown only while it really has nothing to show (no meters).
  const cant = plans[a.id]?.cantRead || a.catalog?.cantRead || "";
  if (cant && !(out.limits || []).length && !(a.id === "kimi" && out.signedIn !== false)) out.cantRead = cant;
  if (a.catalog && a.builtin) Object.assign(out, { usageType: a.catalog.usageType, planNote: tabNote(a.catalog, CATALOG.types), catalog: true });

  // Cursor: its dashboard can say 0% after the CLI was stopped by the limit. The CLI's own transcript is the
  // only sign, so a standing hit replaces the 0% meters, which are known not to count it.
  if (a.id === "cursor") {
    const w = cursorWall(path.join(HOME, ".cursor", "projects"), Date.now(), { resetsAt: (out.limits || []).find((l) => l.resetsAt)?.resetsAt || "" });
    if (w) out.limits = [w];
  }

  // Plan limits, usage and resets only: never spend, overage or top-up meters.
  out.limits = expireResets(planLimitsOnly(out.limits));

  // Antigravity: the last 7 days from agy's own transcripts, like Claude (Omarchy's record is all time).
  if (a.id === "antigravity") {
    const week = agyLastDays(process.env.AGY_DIR || path.join(HOME, ".gemini", "antigravity-cli"));
    if (week) { out.models = modelRows(week); out.modelScope = "last 7 days"; }
  }
  // Models section: live data first, then the editable models.json entries; raw ids get friendly names.
  const built = buildModels({
    plan: out.plan, used: out.models,
    live,
    config: modelsConfig()?.agents?.[a.id]?.models || [],
    seen: loadSeen(a.id, { stateDir: OUT_DIR }),
  });
  out.models = friendlyModels(built, a.name);
  if (typeof built.newModels === "number" && built.newModels > 0) out.newModels = built.newModels;
  const note = modelsNote({ catalog: modelCatalog, liveAt: liveCache[a.id]?.at, now });
  if (note) out.modelsNote = note;
  for (const m of checkAgentData({ ...out, installed: true })) diag.add(a.id, m);
  out.dataWarning = diag.summary(a.id);
  out.today = out.days.length ? out.days[out.days.length - 1].tokens : 0;
  out.hasTokens = a.id === "cursor" ? out.days.some((d) => d.tokens > 0) : out.days.length > 0;   // Cursor keeps no token counts of its own, so a week of zeros is "no source", not "0 used"
  delete out.note;
  agents.push(out);
}

// --------------------------------------------------------- plan detection
// Best-effort, read-only: bin/plan-signals.mjs shapes each agent's own stored
// signals (credentials files, the collector's own data.json record) into a
// detected plan. Only the whitelisted fields land on the agent — never a raw
// signal or token. A failure degrades to one honest "plan check failed" line
// and never blocks the collect run.
// Detection is not run every collect: the result is kept in data.json next to
// a planCheckedAt (ms) stamp, and a re-check happens only when
// needsRecheck(planCheckedAt) says the last check is over a day old, when the
// on-demand <state>/plan-recheck file exists (deleted once a re-check runs),
// or when no check was ever stored. Between re-checks the stored planDetect is
// reused unchanged except that a saved constancePlanPicks pick is applied on
// top again via applyPick; a failed check keeps the last good plan and only
// changes its why — never a guessed plan.
const PLAN_DETECT_IDS = ["claude", "codex", "grok", "antigravity", "copilot"];
const PLAN_RECHECK = path.join(OUT_DIR, "plan-recheck");
const planDetectShape = (d, checkedAt) => ({
  plan: d.plan ?? null, name: d.name || "", known: !!d.known,
  candidates: Array.isArray(d.candidates) ? d.candidates : [],
  why: d.why || "", pickedByYou: !!d.pickedByYou,
  source: d.source || "", missing: d.missing || null, checkedAt,
});
const prevPlanDetect = (id) => {
  const p = prevAgent(id);
  const pd = p?.planDetect;
  return pd && typeof pd === "object" && !Array.isArray(pd) ? { pd, at: Number(p?.planCheckedAt) } : null;
};
try {
  const ui = readJson(path.join(OUT_DIR, "settings.json")) || {};
  const picks = ui.constancePlanPicks || {};
  const catalog = (() => { try { return loadModelCatalog(); } catch { return null; } })();
  const recheckAll = fs.existsSync(PLAN_RECHECK);
  const checkedAt = new Date().toISOString();
  for (const a of agents) {
    if (!PLAN_DETECT_IDS.includes(a.id)) continue;
    const stored = prevPlanDetect(a.id);
    const lastGood = stored && Number.isFinite(stored.at) && stored.at > 0 ? stored : null;
    if (lastGood && !recheckAll && !needsRecheck(lastGood.at, now)) {
      // Between re-checks the stored plan stands; only the owner's pick is
      // re-applied. planNames/planWindows are rebuilt from the catalog so a
      // pick still gets its display name and windows.
      const planList = Array.isArray(catalog?.agents?.[a.id]?.plans) ? catalog.agents[a.id].plans : [];
      const planNames = {}, planWindows = {};
      for (const p of planList) if (p && p.id) {
        planNames[p.id] = p.name || p.id;
        planWindows[p.id] = Array.isArray(p.windows) ? p.windows : [];
      }
      const prevCheckedAt = typeof lastGood.pd.checkedAt === "string" && Number.isFinite(Date.parse(lastGood.pd.checkedAt))
        ? lastGood.pd.checkedAt : new Date(lastGood.at).toISOString();
      a.planDetect = planDetectShape(applyPick({ ...lastGood.pd, agent: a.id, planNames, planWindows }, picks), prevCheckedAt);
      a.planCheckedAt = lastGood.at;
      continue;
    }
    let d = null, failed = "";
    try { d = detectAll([a.id], { catalog, data: agents, picks })[a.id] || null; }
    catch (e) { failed = `plan check failed: ${String(e?.message || e)}`; }
    if (d) {
      a.planDetect = planDetectShape(d, checkedAt);
      a.planCheckedAt = now;
    } else if (lastGood) {
      a.planDetect = { ...lastGood.pd, why: failed || "plan check failed." };
      a.planCheckedAt = lastGood.at;
    } else {
      a.planDetect = { plan: null, name: "", known: false, candidates: [], why: failed || "plan check failed.", pickedByYou: false, source: "", missing: null, checkedAt };
      a.planCheckedAt = 0;
    }
  }
  if (recheckAll) { try { fs.rmSync(PLAN_RECHECK, { force: true }); } catch {} }
} catch (e) {
  const why = `plan check failed: ${String(e?.message || e)}`;
  for (const a of agents)
    if (PLAN_DETECT_IDS.includes(a.id)) {
      const prev = prevPlanDetect(a.id);
      a.planDetect = prev ? { ...prev.pd, why } : { plan: null, known: false, why };
    }
}

// ------------------------------------------------------- multiple accounts
// From Omarchy's own account list (no credentials, no emails). Only agents with
// two or more signed-in accounts get an `accounts` array; chips, the bar number,
// alerts and celebrations then use every account's meters.
{
  const r = spawnSync("omarchy-agent-account-list", ["--json"], { encoding: "utf8", env: ENV, timeout: 20000 });
  let list = null; try { list = JSON.parse(r.stdout || "null"); } catch {}
  const byProvider = buildAccounts(list);
  for (const a of agents) {
    if (byProvider[a.id]) a.accounts = byProvider[a.id].map((x) => ({
      ...x, limits: expireResets(planLimitsOnly([...(x.limits || []), ...((a.accountWalls || {})[x.id] || [])])),
    }));
    delete a.accountWalls;
  }
}

// ------------------------------------------------- "now available" login notice
// The first time an agent whose tab is hidden gets a login, tell the user once.
// Hidden = hidden by the user while installed, or not installed with "hide
// uninstalled" on. State lives in agent-logins.json; the first run only records.
{
  const ui = readJson(path.join(OUT_DIR, "settings.json")) || {};
  const settings = { hiddenAgents: Array.isArray(ui.hiddenAgents) ? ui.hiddenAgents : [], hideUninstalled: ui.hideUninstalledAgents !== false };
  const LOGINS = path.join(OUT_DIR, "agent-logins.json");
  // A hidden-because-uninstalled agent that is now installed: its tab reappears; tell the user once.
  const INSTALLS = path.join(OUT_DIR, "agent-installs.json");
  const inst = planInstallNotices(prev?.agents, agents, settings, readJson(INSTALLS));
  for (const a of inst.notify) {
    spawnSync("notify-send", ["-a", "Cook Meter", "-t", "8000", "-u", "normal", "-i", "emblem-ok-symbolic", "-h", "boolean:suppress-sound:true",
      `${a.name} is now available`, "It's installed - its tab has been added."], { env: ENV, timeout: 5000 });
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(INSTALLS, JSON.stringify(inst.notified) + "\n", { mode: 0o600 });
  const { notify, seen } = planLoginNotices(agents, settings, readJson(LOGINS));
  for (const a of notify) {
    spawnSync("notify-send", ["-a", "Cook Meter", "-t", "8000", "-u", "normal", "-i", "emblem-ok-symbolic", "-h", "boolean:suppress-sound:true",
      `${a.name} is now available`, "You're signed in. Its tab is hidden - turn it on in the gear settings."], { env: ENV, timeout: 5000 });
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(LOGINS, JSON.stringify(seen) + "\n", { mode: 0o600 });
}

// ------------------------------------------------------------ notifications
// One desktop notification per limit window that passes the threshold, for
// every agent that reports usage. State lives in notified.json so a window that
// stays high does not re-notify on each refresh; it re-arms once usage drops
// below the threshold (or the window resets, which changes its resetsAt).
const argAfter = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? Number(process.argv[i + 1]) : NaN; };
const THRESHOLD = (Number.isFinite(argAfter("--notify")) ? argAfter("--notify") : 95) / 100;
const NOTIFIED = path.join(OUT_DIR, "notified.json");
function untilReset(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return "";
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), dd = Math.floor(h / 24);
  return dd > 0 ? `resets in ${dd}d ${h % 24}h` : h > 0 ? `resets in ${h}h ${m % 60}m` : `resets in ${Math.max(1, m)}m`;
}
// When a SESSION meter's warning (or limit alert) fires, write handoff/HANDOFF.md in the active repo and point AGENTS.md at
// it, rebuilt each time. One note per run, for the agent closest to its limit. Switch it off in the gear settings.
// The handoff note has its own trigger, not the alert threshold: a SESSION meter at 90% or more, once per usage window
// (remembered in handoff-fired.json). It asks the first time instead of writing; see maybeWriteHandoff.
const HANDOFF_FIRED = path.join(OUT_DIR, "handoff-fired.json");
function handoffCheck(list) {
  try {
    const { toFire, memory } = planHandoffTriggers(list, readJson(HANDOFF_FIRED) || {});
    if (toFire.length) {
      const r = maybeWriteHandoff({ sent: toFire, settings: readJson(path.join(OUT_DIR, "settings.json")), untilReset,
        projectsDir: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), "projects"), squadDirFile: path.join(OUT_DIR, "squad-dir"),
        pendingFile: path.join(OUT_DIR, "handoff-pending.json") });
      if (r) for (const item of toFire) markHandoffFired(memory, item);   // asked, waiting or written: never again this window
      if (r === "asked")   // the first time only: nothing was written; the panel asks
        spawnSync("notify-send", ["-a", "Cook Meter", "-t", "8000", "-u", "normal", "-i", "dialog-question", "-h", "boolean:suppress-sound:true",
          "Handoff note waiting for your OK", "A session is at 90% or more. Open Cook Meter to allow, skip or turn off handoff notes."], { env: ENV, timeout: 5000 });
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(HANDOFF_FIRED, JSON.stringify(memory) + "\n", { mode: 0o600 });
  } catch (e) { diag.add("handoff", `couldn't write the handoff note: ${String(e.message || e)}`); }
}
function notifyHighUsage(list) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { toSend, memory } = planAlerts(list, readJson(NOTIFIED) || {}, THRESHOLD);
  for (const item of toSend) {
    const { title, body } = alertText(item, untilReset(item.limit.resetsAt));
    const r = spawnSync("notify-send", ["-a", "Cook Meter", "-t", "8000", "-u", "normal", "-i", "dialog-warning", "-h", "boolean:suppress-sound:true", title, body], { env: ENV, timeout: 5000 });
    if (r.status === 0) {
      markFired(memory, item); // a failed send is not remembered, so it retries; a sent one never repeats this window
    }
  }
  fs.writeFileSync(NOTIFIED, JSON.stringify(memory) + "\n", { mode: 0o600 });
}
// ------------------------------------------------------- reset celebration
// A session/weekly meter that fell by more than 50 points: flag it for the
// panel (chip flash + confetti) and send one silent notification.
// Volume 0-100 comes from the panel (0 when the sound switch is off); run by
// hand it defaults to 60. One cha-ching per run, however many agents reset.
const SOUND_VOLUME = Number.isFinite(argAfter("--volume")) ? argAfter("--volume") : 60;
const pendingResets = [];
const RESET_FIRED = path.join(OUT_DIR, "reset-fired.json");   // which windows already celebrated, kept across restarts
const resetFiredRaw = readJson(RESET_FIRED);
const resetFired = resetFiredRaw && typeof resetFiredRaw === "object" && !Array.isArray(resetFiredRaw) ? resetFiredRaw : {};
applyResets(agents, prev?.agents, (a, windows, info) => pendingResets.push({ a, windows, info }), Date.now(), resetFired);
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(RESET_FIRED, JSON.stringify(resetFired) + "\n", { mode: 0o600 });

// ------------------------------------------------------------- usage history
// data.json gains a 30-day `history` per agent and a top-level `weekly`, built
// from <state>/agent-usage-tabs/history.json (bin/usage-history.mjs). A fresh
// install is backfilled from our own collectors' local logs for the days before
// Omarchy's 7-day record reaches — only dates that have no tokens yet, so the
// Omarchy record stays the primary source. A failure here is a diag line, never
// a crashed run.
const HISTORY_FILE = path.join(OUT_DIR, "history.json");
const HISTORY_READERS = { opencode: readOpencodeUsage, kimi: readKimiUsage, qwen: readQwenUsage, dsh: readDshUsage, mcode: readMcodeUsage };
const historyNow = Date.now();
let history = { schemaVersion: 1, days: {} };
try {
  history = loadHistory(HISTORY_FILE);
  for (const [id, read] of Object.entries(HISTORY_READERS)) {
    if (!installedIds.has(id)) continue;
    try {
      const usage = read({ home: HOME, env: ENV });
      for (const d of usage?.days || []) {
        if (!d || typeof d.date !== "string" || typeof d.tokens !== "number" || !Number.isFinite(d.tokens)) continue;
        const day = (history.days[d.date] ||= {});
        const rec = (day[id] ||= { tokens: null, peaks: {}, resets: 0 });
        if (rec.tokens === null || rec.tokens === undefined) rec.tokens = d.tokens;
      }
    } catch (e) { diag.add(id, `usage-history backfill failed: ${String(e.message || e)}`); }
  }
  const resetsByAgent = {};
  for (const { a } of pendingResets) if (a && typeof a.id === "string") resetsByAgent[a.id] = (resetsByAgent[a.id] || 0) + 1;
  history = recordDay(history, agents, historyNow, resetsByAgent);
  saveHistory(HISTORY_FILE, history);
} catch (e) {
  diag.add("history", `usage history failed: ${String(e.message || e)}`);
}
const namesById = {};
for (const a of agents) namesById[a.id] = a.name;
for (const a of agents) a.history = agentSeries(history, a.id, historyNow).map(({ date, tokens }) => ({ date, tokens }));
const weekly = weeklySummary(history, historyNow, namesById);

let announcements = null;
for (const { a, windows, info } of pendingResets) {
  if (info.kind === "surprise") {
    // Ask agyresets.com (once per run, only now) whether the Antigravity team announced it.
    if (a.id === "antigravity") {
      announcements ??= await fetchResets({ now: Date.now() });
      info.confirmed = corroborate(announcements, info.details, Date.now(), a.plan);
    }
    a.resetConfirmed = !!info.confirmed;
  }
  const assets = resetAssets(info.kind);               // surprise resets get their own picture and sound
  const n = resetNotice(a, windows, info);
  if (a.id === "antigravity" && info.kind === "surprise") {
    try { writeSurpriseState(surpriseStateFile(OUT_DIR), "record", Number(a.resetAt)); }
    catch (e) { diag.add("antigravity", "couldn't save surprise notification state", { error: String(e.message || e) }); }
    const notice = spawn(process.execPath, [path.join(HERE, "antigravity-surprise.mjs"), "notify", String(a.resetAt), n.title, n.body], {
      env: ENV, detached: true, stdio: "ignore",
    });
    notice.on("error", (e) => diag.add("antigravity", "couldn't launch surprise notification", { error: String(e.message || e) }));
    notice.unref();
    continue;
  }
  spawnSync("notify-send", resetNotifyArgs(n, path.join(HERE, "..", "notify", assets.image)), { env: ENV, timeout: 5000 });
}
const immediateKind = immediateResetKind(pendingResets);
if (immediateKind && SOUND_VOLUME > 0) playSound(SOUND_VOLUME, path.join(HERE, "..", "sounds", resetAssets(immediateKind).sound));

notifyHighUsage(agents);
handoffCheck(agents);

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmp = `${OUT}.${process.pid}.tmp`;
diag.flush();
fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, version: VERSION, generatedAt: Date.now(), agents, weekly }, null, 1) + "\n", { mode: 0o600 });
fs.renameSync(tmp, OUT);
