// Constance: which agents she may hand work to right now, and how to launch each one headless.
//
// An agent is available only when every rule below holds (anything else is skipped, with the reason):
//   - it is installed and has a headless launch here (LAUNCH below);
//   - it is not Claude: Claude is Constance herself, on the owner's one paid plan;
//   - it is signed in and the panel can read its limits (no can't-read / sign-in-needed state);
//   - it reports at least one limit, and the account she would use is under RED (a reading we can't
//     see can't prove it is under its limit);
//   - the reading is fresh (data.json written in the last FRESH_MS);
//   - it can't start charging: no bring-your-own-key agents, and Devin only while SWE-2 Flash is free;
//     a free-models-only agent (LAUNCH freeOnly) can't charge at all, so unreadable or missing
//     limits don't disqualify it — it comes back as a last-resort fallback instead (see preferOrder);
//   - it can run inside the sandbox (bin/constance-sandbox.mjs), because it runs with its prompts off.
// Pure functions; bin/constance.mjs feeds them data.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { kiloArgs, costCheck, pickFreeModel, KILO_DEFAULT_MODEL } from "./kilo-free.mjs";
import { buildArgs as agyArgs } from "./agy-headless.mjs";
import { stripAds } from "./freebuff-ads.mjs";
import { scoreRows } from "./constance-scorecard.mjs";
import { sandboxProblem, PROFILES, KEYRING_SWITCHES } from "./constance-sandbox.mjs";
import { AGENTS as KEYRING_LOGINS, loginReadable as keyringLoginReadable } from "./constance-keyring-login.mjs";
import { stateDir as constanceStateDir } from "./constance-jobs.mjs";
import { activePauses } from "./constance-pauses.mjs";
import { reasonFor } from "./constance-reasons.mjs";
import { INSTANCES, stateDir as instanceStateDir } from "./constance-instances.mjs";

export const RED = 0.85;                               // the panel's red line: a meter above it is near the wall
export const FRESH_MS = 15 * 60 * 1000;
export const FALLBACK_NOTE = "free models only; lowest-priority fallback";
// Same date as DEVIN_FLASH_FREE_UNTIL in bin/collect.mjs (constance-agents.test.mjs checks they match).
export const DEVIN_FREE_UNTIL = Date.UTC(2026, 11, 4, 18, 0);

// Headless launches with each agent's skip-permissions flag, the same flags as bin/agent-here.sh
// (the test checks they match). The prompt is the last argument. Devin is pinned to its free model.
export const LAUNCH = {
  // claude is Lead Chef by default (judge refuses it unless claudeWorker is on);
  // same headless flags as bin/constance-takeover.mjs's sandboxed worker.
  claude: { cli: "claude", args: (p, o = {}) => [...(o.model ? ["--model", o.model] : []), "--dangerously-skip-permissions", "-p", p], skip: "--dangerously-skip-permissions" },
  antigravity: { cli: "agy", args: (p, o = {}) => ["--dangerously-skip-permissions", ...agyArgs({ prompt: p, model: o.model, effort: o.effort, timeoutSec: o.timeoutSec })], skip: "--dangerously-skip-permissions" },
  grok: { cli: "grok", args: (p, o = {}) => ["--permission-mode", "bypassPermissions", ...(o.model ? ["-m", o.model] : []), "-p", p], skip: "--permission-mode bypassPermissions" },
  copilot: { cli: "copilot", args: (p, o = {}) => ["--allow-all", "--no-ask-user", ...(o.model ? ["--model", o.model] : []), "-p", p], skip: "--allow-all" },
  devin: { cli: "devin", freeOnly: true, args: (p, o = {}) => {
    const a = ["--permission-mode", "dangerous", "--respect-workspace-trust", "false"];
    // o.model: a string is pinned via --model, null means no --model flag at
    // all (Devin uses its own default), undefined keeps the free-model pin.
    const model = o.model === undefined ? "swe-2-flash-medium" : o.model;
    if (model !== null) a.push("--model", model);
    return [...a, "-p", p];
  }, skip: "--permission-mode dangerous --respect-workspace-trust false" },
  codex: { cli: "codex", args: (p, o = {}) => ["exec", "--dangerously-bypass-approvals-and-sandbox", ...(o.model ? ["-m", o.model] : []), p], skip: "--dangerously-bypass-approvals-and-sandbox" },
  cursor: { cli: "cursor-agent", args: (p, o = {}) => ["-p", "--yolo", "--trust", ...(o.model ? ["--model", o.model] : []), p], skip: "--yolo --trust" },
  // kilo run is already inside its worktree (spawn cwd), so no --dir. o.model
  // wins only while kiloArgs proves it free; an absent or refused model falls
  // back to the best explicitly-free id in the collector's live `kilo models`
  // list, then to the free auto router — never a paid model. costCheck still
  // fails the job if the run ever bills.
  kilo: { cli: "kilo", freeOnly: true, args: (p, o = {}) => {
    if (o.model != null && o.model !== "") {
      try { return kiloArgs(p, o.model); } catch {}
    }
    return kiloArgs(p, pickFreeModel([], { live: kiloLiveModels(), fallback: KILO_DEFAULT_MODEL }));
  }, skip: "--auto" },
};

export function launchCommand(id, prompt, o = {}) {
  const l = LAUNCH[id];
  return l ? [l.cli, ...l.args(prompt, o)] : null;
}

// The collector's cached `kilo models` list (live-models.json sits next to the
// constance state dir). Only the cache is read — a launch never runs the CLI
// itself; a missing or unreadable cache just means no live picks.
function kiloLiveModels() {
  try {
    const ms = JSON.parse(fs.readFileSync(path.join(path.dirname(constanceStateDir()), "live-models.json"), "utf8"))?.kilo?.models;
    return Array.isArray(ms) ? ms : [];
  } catch { return []; }
}

// How many copies of the same agent Constance may run at once (a copy is a
// separate git worktree + branch + sandbox, tracked as its own worker "Devin 1"..)
// and whether the machine has room for another: see constance-ramp.mjs.

// A reading that failed because the network did, not because the agent did:
// the collector's status/cantRead text carries one of these markers. The
// "network" word alone is NOT enough — a model named "network-pro" or a status
// of "network: ok" is ordinary text, so it only counts next to a failure word
// (or inside the parenthesised "(network)" the collectors write).
const NETWORK_MARKERS = [
  /EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EHOSTUNREACH|ENETUNREACH/i,
  /timed?\s*out|timeout/i,
  /unavailable right now/i,
  /fetch failed|failed to fetch|network request failed|getaddrinfo/i,
  /\bnetwork\b[^.\n]{0,50}?\b(?:down|fail|failed|failure|error|unreachable|unavailable|refused|reset|offline)\b/i,
  /\b(?:down|fail|failed|failure|error|unreachable|unavailable|refused|reset|offline)\b[^.\n]{0,50}?\bnetwork\b/i,
  /\(\s*network\s*\)/i,
];
function networkReading(a) {
  const text = [a.cantRead, a.status].filter((s) => typeof s === "string" && s.trim()).join("\n");
  return text !== "" && NETWORK_MARKERS.some((re) => re.test(text));
}

// "2h 10m" / "3d 4h" / "45m" for a duration in ms — the limit-pct next step's
// "(in …)" when a meter's resetsAt is known.
function resetInWords(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return `${d}d ${h % 24}h`;
  if (h) return `${h}h ${m % 60}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

// A limit's percent as a number, or NaN when the source reported no number.
// Number() alone would read null/""/false/[] as 0 and make a meter with no
// reading look like a real 0% — malformed input must never make an agent
// available. `true` still coerces to 1 (pinned by the tests).
function pctOf(l) {
  const p = l && l.percent;
  if (typeof p === "number") return Number.isFinite(p) ? p : NaN;
  if (typeof p === "string") { const t = p.trim(); return t !== "" && Number.isFinite(Number(t)) ? Number(t) : NaN; }
  return p === true ? 1 : NaN;
}

// Each registered account is its own source of capacity: she can use whichever
// login has the most room, not only the seated one. accounts[] (2+ signed-in
// accounts) lists every login; without it the agent's own limits are the only
// source. An account entry with no readable limits is not a source at all.
function sourcesOf(a) {
  const accs = (Array.isArray(a.accounts) ? a.accounts : [])
    .filter((x) => x && typeof x === "object")
    .map((x) => ({ id: x.id || "", label: x.label || "", limits: Array.isArray(x.limits) ? x.limits : [] }))
    .filter((s) => s.limits.some((l) => Number.isFinite(pctOf(l))));
  if (accs.length) return accs;
  return [{ id: "", label: "", limits: Array.isArray(a.limits) ? a.limits : [] }];
}

// One source's meters rolled up: fullest percent, whether it sits at a wall,
// and the limit to blame when it blocks.
function statsOf(limits) {
  const ls = (Array.isArray(limits) ? limits : []).filter((l) => Number.isFinite(pctOf(l)));
  if (!ls.length) return null;
  const hit = ls.find((l) => l.hitAt && pctOf(l) >= 1) || null;
  const fullest = ls.reduce((m, l) => (pctOf(l) > pctOf(m) ? l : m), ls[0]);
  return { ls, hit, fullest, worst: pctOf(fullest) };
}

// settings.json's keyring opt-ins, read once per judgeAll (the IO boundary —
// judge() itself stays pure and never reads a file or a secret). The file sits
// next to the constance state dir, the same one constance-ctx.readSettings()
// reads; unreadable or absent settings leave every opt-in off.
function keyringSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(path.dirname(constanceStateDir()), "settings.json"), "utf8"));
    if (!s || typeof s !== "object" || Array.isArray(s)) return { agents: [], login: {} };
    const login = s.constanceKeyringLogin;
    return {
      agents: Array.isArray(s.constanceKeyringAgents) ? s.constanceKeyringAgents.map(String) : [],
      login: login && typeof login === "object" && !Array.isArray(login) ? login : {},
    };
  } catch { return { agents: [], login: {} }; }
}

// The dir agent-pauses.json lives in: the same constance state dir the store
// uses, instance-aware exactly like constance-ctx's `base` (A keeps the plain
// dir, B/C the -b/-c siblings). Read once per judgeAll — judge() itself stays
// pure and only sees the map it is handed.
function pausesDir() {
  const base = constanceStateDir();
  const inst = process.env.CONSTANCE_INSTANCE;
  return INSTANCES.includes(inst) ? instanceStateDir(inst, base) : base;
}

// The keyring probe (loginReadable -> secret-tool) runs on every status read,
// and each status read is a separate CLI process, so its 60 s cache is a small
// JSON file in the Constance state dir — the same place jobs.json lives. The
// cache key carries the agent id and BOTH keyring settings
// (constanceKeyringLogin, constanceKeyringAgents), so any change to either
// misses and re-probes. An injected keyringRun gets a per-process id so a
// test's fake lookup never shares an entry with the real secret-tool or with
// a different fake; in production there is no keyringRun and every process
// shares the "default" key.
export const KEYRING_PROBE_TTL_MS = 60 * 1000;
const KEYRING_PROBE_CACHE = "keyring-probe-cache.json";
const probeRunIds = new WeakMap();
let probeRunSeq = 0;
const probeRunKey = (run) => {
  if (typeof run !== "function") return "default";
  if (!probeRunIds.has(run)) probeRunIds.set(run, ++probeRunSeq);
  return `run:${process.pid}:${probeRunIds.get(run)}`;
};
const probeSettingsKey = (keyringLogin, keyringAgents) => {
  try { return JSON.stringify([keyringLogin ?? null, Array.isArray(keyringAgents) ? keyringAgents : null]) ?? ""; }
  catch { return ""; }
};
function readProbeCache(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}
function writeProbeCache(file, cache, now) {
  try {
    // Drop stale entries so the file stays small; an expired entry is simply
    // re-probed on the next read.
    for (const [k, e] of Object.entries(cache)) {
      if (!e || typeof e !== "object" || !Number.isFinite(e.at) || now - e.at < 0 || now - e.at >= KEYRING_PROBE_TTL_MS) delete cache[k];
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache) + "\n");
    fs.renameSync(tmp, file);
  } catch {}
}

// The agent pauses still in force at `now` (agent-pauses.json via
// constance-pauses.mjs): expired entries are already dropped — and pruned
// from the file — so an agent whose retry time passed is un-paused here.
function pausesNow(now) {
  try { return activePauses(pausesDir(), now); } catch { return {}; }
}

// { id, name, account, accountId, available, reason, worst, resetsAt, blockTitle, needsSetting } for one agent.
// needsSetting ({ why, setting, label? }) is set only when a settings switch is the whole
// fix for the skip reason — the panel shows those agents outside "can't use" with
// the exact switch name instead of making the owner dig through a collapsed list.
// `account`/`accountId` name the login she would use ("" / null for a
// single-account agent, so those look exactly as before). `keyringAgents` is
// settings.json constanceKeyringAgents and `keyringLogin` its
// constanceKeyringLogin map; judgeAll fills both from settings.json unless the
// caller passes them. `keyringLoginOk` is judgeAll's per-agent probe result
// (loginReadable): the per-job-login note is added only for an agent whose
// lookup actually returned a secret — config alone never proves the keyring
// can be read (job 1506: copilot was judged available, then launch failed
// "keyring lookup failed"). A caller may pass the map itself; absent or
// false entries keep the ordinary sandboxed-keyring skip.
// A Devin row running on a free model found in its own live list (the
// catalog's free windows ended) says so: "...; free model swe-x from its live list".
export function judge(a, opts = {}) {
  const r = judgeOne(a, opts);
  const dp = opts && opts.devinPick;
  if (r && r.available && r.id === "devin" && dp && dp.on === true && dp.liveFree === true && dp.model)
    return { ...r, reason: `${r.reason}; free model ${dp.model} from its live list (the catalog's free window ended)` };
  return r;
}

function judgeOne(a, { now = Date.now(), generatedAt = now, sandbox = null, devinPick = null, claudeWorker = false, keyringAgents = [], keyringLogin = null, keyringLoginOk = null, pauses = null } = {}) {
  a = a && typeof a === "object" ? a : {};
  const base = { id: a.id, name: a.name || a.id, account: "", accountId: null, available: false, worst: null, resetsAt: null, blockTitle: null };
  // devinPick is pickDevinModel()'s verdict (bin/devin-model.mjs): when present
  // it replaces the DEVIN_FREE_UNTIL date check, so a newer free window in
  // model-catalog.json takes effect without a code change.
  const dp = a.id === "devin" && devinPick && typeof devinPick === "object" ? devinPick : null;
  if (dp && dp.on === true) { base.devinModel = dp.model ?? null; base.devinModelWhy = dp.why ?? null; }
  // Set when a keyring agent's per-job login (below) clears the sandbox's
  // keyring refusal; appended to whatever reason judge() ends with.
  let keyringNote = "";
  // Every skip carries reasonKey/next from bin/constance-reasons.mjs (null
  // when no table key fits, e.g. a bring-your-own-key wall); `reason` itself
  // is unchanged for existing callers.
  const no = (reason, key, vars) => {
    const r = { ...base, reason: reason + keyringNote, reasonKey: null, next: null };
    const rr = key ? reasonFor(key, { agent: base.name || a.id, ...(vars || {}) }) : null;
    if (rr) { r.reasonKey = rr.key; r.next = rr.next; }
    return r;
  };
  if (a.id === "claude" && claudeWorker !== true) {
    const r = no('Claude works only as Lead Chef unless you turn on "Claude may work as a worker" in Settings', "setting-off", { setting: "Claude may work as a worker" });
    // Same rule as the keyring flag below: only an installed, signed-in agent is
    // "one setting away" (this check runs before those rules, so gate by hand).
    if (a.installed !== false && a.signedIn !== false) r.needsSetting = { why: "Claude is Constance's Lead Chef; it can also take worker jobs", setting: "constanceClaudeWorker" };
    return r;
  }
  if (a.installed === false) return no("not installed", "not-installed");
  // freebuff's CLI has no headless/prompt mode at all (docs/agents-freebuff-kilo.md).
  if (a.id === "freebuff") return no("interactive only: no headless mode (see docs/agents-freebuff-kilo.md)", "no-launch");
  if (!LAUNCH[a.id]) return no("no headless launch known", "no-launch");
  // Constance paused this agent herself (a wall it reported, a plan that
  // needs the owner): hold off until the pause's retry time. `pauses` is
  // judgeAll's activePauses() map — already expired-filtered — but the
  // until check is repeated so a hand-built map can't pause forever.
  const p = pauses && typeof pauses === "object" ? pauses[a.id] : null;
  if (p && Number.isFinite(p.until) && p.until > now) return no(p.reason ? `paused: ${p.reason}` : "paused", "paused");
  // Every worker runs with its prompts off, so only inside the sandbox: one
  // that can't be sandboxed is never available (bin/constance-sandbox.mjs).
  const boxed = sandbox ? sandbox(a.id) : "";
  // A keyring-login agent (copilot/cursor/antigravity) whose login is handed to
  // each job instead — settings.json constanceKeyringLogin[agent] === true,
  // constance-keyring-login.mjs has a real delivery for it, AND judgeAll's
  // one-time probe found the keyring lookup actually returns a secret — needs
  // no desktop keyring inside the sandbox. Re-check with a prepared-login
  // placeholder ({env, files}; judge never reads a secret): it counts only
  // when the injected check reports exactly sandboxProblem's own verdict — so
  // a missing bwrap or a foreign sandbox answer still refuses — and the
  // placeholder clears it.
  if (boxed && keyringLogin && keyringLogin[a.id] === true && keyringLoginOk?.[a.id] === true) {
    const kr = KEYRING_LOGINS[a.id];
    if (kr && kr.deliver != null) {
      try {
        if (sandboxProblem(a.id, keyringAgents) === boxed && sandboxProblem(a.id, keyringAgents, { env: {}, files: [] }) === "")
          keyringNote = "; login handed per job, no keyring";
      } catch {}
    }
  }
  if (boxed && !keyringNote) {
    const r = no(`can't run sandboxed: ${boxed}`);
    // The desktop-keyring opt-in is the one sandbox refusal a settings switch
    // fixes outright, so flag it for the panel. Only a signed-in agent
    // qualifies — a missing login is not "one setting away" — and only when the
    // reported problem IS the opt-in: boxed must equal sandboxProblem's own
    // verdict, so a missing bwrap or xdg-dbus-proxy never gets flagged.
    // The per-job login switch is already on and the lookup found nothing:
    // telling the owner to turn it on would send them in a circle.
    try {
      const sw = KEYRING_SWITCHES[a.id];
      if (sw && keyringLogin?.[a.id] === true && keyringLoginOk?.[a.id] === false
          && Array.isArray(keyringAgents) && boxed === sandboxProblem(a.id, keyringAgents)) {
        const how = a.id === "copilot" ? 'run "copilot login"' : `sign in to ${a.name || a.id} again`;
        const lost = no(`can't run sandboxed: its login is in the desktop keyring. "${sw.safer}" is on, but no saved login was found there: ${how}, or unlock the keyring`, "keyring-locked");
        lost.needsSetting = { why: "no saved login in the keyring", setting: "constanceKeyringLogin", label: sw.safer };
        return lost;
      }
    } catch {}
    try {
      if (a.signedIn !== false && Array.isArray(keyringAgents) && !keyringAgents.includes(a.id)
          && PROFILES[a.id] && PROFILES[a.id].keyring === true
          && boxed === sandboxProblem(a.id, keyringAgents))
        r.needsSetting = { why: "its login lives in the desktop keyring, which the sandbox keeps closed", setting: "constanceKeyringAgents", label: KEYRING_SWITCHES[a.id]?.safer };
    } catch {}
    // The keyring opt-in is the fix only when needsSetting was just flagged;
    // every other sandbox refusal is a missing/broken sandbox itself.
    if (r.needsSetting) {
      const sw = KEYRING_SWITCHES[a.id];
      const rr = reasonFor("keyring-optin", { agent: base.name || a.id, setting: sw?.safer || sw?.keyring || a.id });
      r.reasonKey = "keyring-optin"; r.next = rr ? rr.next : null;
    } else {
      const rr = reasonFor("sandbox-missing", { agent: base.name || a.id });
      r.reasonKey = "sandbox-missing"; r.next = rr ? rr.next : null;
    }
    return r;
  }
  if (a.usageType === "byok_no_limits") return no("bring-your-own-key: would charge");
  if (a.id === "devin") {
    if (dp) { if (dp.on !== true) return no(dp.why || "Devin is off"); }
    else if (now >= DEVIN_FREE_UNTIL) return no("free SWE-2 Flash window ended: would charge");
  }
  if (a.signedIn === false) {
    // The record's own status/flag tells an expired login apart from one that
    // was never made ("Sign-in expired ...", loginExpired) — same skip reason,
    // different reasonKey and next step.
    const expired = a.loginExpired === true || /expired/i.test(String(a.status || ""));
    return no("sign-in needed", expired ? "signin-expired" : "signin-needed");
  }
  // Freshness is computed before the limit-reading checks: a freeOnly agent
  // needs no reading at all, but a stale snapshot can't prove it stays signed in.
  const age = now - generatedAt;
  const fresh = age >= 0 && age < FRESH_MS;
  // A free-models-only agent can't charge (its launch pins a free model and the
  // paid-model/cost checks still fail any job that bills), so cantRead or an
  // empty limits list make it a fallback, not a refusal. `worst` stays null:
  // there is no reading to rank it by, and preferOrder puts fallbacks last.
  const freeOnly = LAUNCH[a.id].freeOnly === true;
  const fallback = () => ({ ...base, available: true, fallback: true, reason: FALLBACK_NOTE + keyringNote });
  // A freeOnly agent has no meters to go stale (kilo reports none at all),
  // so cantRead falls back even on an old snapshot; paid-capable agents still
  // need a fresh reading to prove they stay under their limits.
  if (a.cantRead) {
    if (freeOnly) return fallback();
    // A reading that failed on the network gets the network key, not the
    // generic can't-read one — it retries by itself.
    return no("can't read its limits", networkReading(a) ? "network" : "cant-read");
  }
  if (a.unsure) return no("reading is unsure", "stale-reading");
  if (!fresh) return no("usage reading is out of date", "stale-reading");
  const srcs = sourcesOf(a).map((s) => ({ ...s, st: statsOf(s.limits) })).filter((s) => s.st);
  if (!srcs.length) return freeOnly ? fallback() : no("reports no limits", "cant-read");
  // Her pick: a source under the red line with the most room; when every source
  // is blocked she still names the one closest to freeing up.
  const open = srcs.filter((s) => !s.st.hit && s.st.worst < RED);
  const pick = (open.length ? open : srcs).reduce((m, s) => (s.st.worst < m.st.worst ? s : m));
  const r = { ...base, worst: pick.st.worst, account: pick.label || "", accountId: pick.id || null };
  // The limit that blocks her (the hit one, or the fullest one) brings its reset time along, so the
  // panel can say "at 99%, resets in 3h" instead of just "at 99%".
  const blocker = (l) => ({ resetsAt: l?.resetsAt || null, blockTitle: l?.title || null });
  if (pick.st.hit) {
    const rr = reasonFor("limit-hit", { agent: base.name || a.id, pct: Math.round(pctOf(pick.st.hit) * 100) });
    return { ...r, ...blocker(pick.st.hit), reason: "hit its limit" + keyringNote, reasonKey: "limit-hit", next: rr ? rr.next : null };
  }
  if (pick.st.worst >= RED) {
    const pct = Math.round(pick.st.worst * 100);
    // The fullest meter's reset time, when the source reported one, makes the
    // next step concrete; without it the step stays generic — never a
    // dangling "after".
    const raw = pick.st.fullest?.resetsAt;
    const resetAt = Number.isFinite(raw) ? raw : Date.parse(String(raw || ""));
    const resetMs = resetAt - now;
    const reset = Number.isFinite(resetMs) && resetMs > 0 ? ` (in ${resetInWords(resetMs)})` : "";
    const rr = reasonFor("limit-pct", { agent: base.name || a.id, pct, reset, after: reset ? " after that" : " after the reset" });
    return { ...r, ...blocker(pick.st.fullest), reason: `at ${pct}% of a limit` + keyringNote, reasonKey: "limit-pct", next: rr ? rr.next : null };
  }
  return { ...r, available: true, reason: `under its limits (fullest ${Math.round(pick.st.worst * 100)}%)` + keyringNote };
}

export function judgeAll(data, now = Date.now(), { sandbox = null, devinPick = null, claudeWorker = false, keyringAgents, keyringLogin, keyringRun = null, pauses } = {}) {
  const generatedAt = Number(data?.generatedAt) || 0;
  const agents = Array.isArray(data?.agents) ? data.agents : [];
  // The keyring opt-ins live in settings.json; read them once here so judge()
  // stays pure. A caller may pass either option explicitly; absent settings
  // leave every opt-in off and nothing changes.
  if (keyringAgents === undefined || keyringLogin === undefined) {
    const s = keyringSettings();
    if (keyringAgents === undefined) keyringAgents = s.agents;
    if (keyringLogin === undefined) keyringLogin = s.login;
  }
  // Probe each opted-in keyring agent's real login lookup — never per
  // judge() call, which stays pure. loginReadable runs the agent's
  // secret-tool lookup and returns only a boolean; the secret is discarded
  // inside constance-keyring-login.mjs and never reaches judge() or a result.
  // Only agents being judged, opted in (constanceKeyringLogin[id] === true)
  // and able to receive a per-job login (deliver != null) are probed;
  // `keyringRun` lets tests inject a fake lookup so the real keyring is never
  // touched. Results are cached for KEYRING_PROBE_TTL_MS in the Constance
  // state dir (see above) so the separate CLI processes behind each status
  // read don't each run secret-tool; judgeAll's `now` is the clock.
  // With no sandbox callback the probe can't matter — judge() only consults
  // keyringLoginOk when boxed — so it is skipped entirely.
  const keyringLoginOk = {};
  if (typeof sandbox === "function" && keyringLogin && typeof keyringLogin === "object") {
    const deps = typeof keyringRun === "function" ? { run: keyringRun } : {};
    const cacheFile = path.join(constanceStateDir(), KEYRING_PROBE_CACHE);
    const cache = readProbeCache(cacheFile);
    const settingsKey = probeSettingsKey(keyringLogin, keyringAgents);
    const runKey = probeRunKey(keyringRun);
    const probed = new Set();
    let dirty = false;
    for (const a of agents) {
      const id = a && typeof a === "object" ? a.id : null;
      if (typeof id !== "string" || probed.has(id) || keyringLogin[id] !== true) continue;
      probed.add(id);
      const kr = KEYRING_LOGINS[id];
      if (!kr || kr.deliver == null) continue;
      const ckey = `${id} ${settingsKey} ${runKey}`;
      const hit = cache[ckey];
      if (hit && typeof hit === "object" && typeof hit.ok === "boolean" && Number.isFinite(hit.at)
          && hit.at <= now && now - hit.at < KEYRING_PROBE_TTL_MS) {
        keyringLoginOk[id] = hit.ok;
        continue;
      }
      const ok = keyringLoginReadable(id, deps);
      keyringLoginOk[id] = ok;
      cache[ckey] = { at: now, ok };
      dirty = true;
    }
    if (dirty) writeProbeCache(cacheFile, cache, now);
  }
  // Pauses are state-dir IO like settings.json: read once here so judge()
  // stays pure. A caller may pass the map explicitly; undefined reads
  // agent-pauses.json, null means "no pauses".
  if (pauses === undefined) pauses = pausesNow(now);
  return agents.filter((a) => a && typeof a === "object").map((a) => judge(a, { now, generatedAt, sandbox, devinPick, claudeWorker, keyringAgents, keyringLogin, keyringLoginOk, pauses }));
}

// The env that pins a CLI to a registered account's home, or {} when the job
// should use the seated account (its login already lives in the primary home).
// Only claude/codex/grok have registered homes; reads Omarchy's account
// registry — ids and paths, never tokens.
const ACCOUNT_HOMES = { claude: ["CLAUDE_CONFIG_DIR", ".claude"], codex: ["CODEX_HOME", ".codex"], grok: ["GROK_HOME", ".grok"] };
export function accountEnv(agentId, accountId, env = process.env) {
  const spec = ACCOUNT_HOMES[agentId];
  if (!spec || !accountId) return {};
  const home = env.HOME || os.homedir();
  const file = path.join(env.XDG_STATE_HOME || path.join(home, ".local/state"), "omarchy", "agents", "accounts", `${agentId}.json`);
  let reg; try { reg = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
  const acc = (Array.isArray(reg?.accounts) ? reg.accounts : []).find((x) => x && x.id === accountId);
  const loginHome = acc && (acc.login || acc.home);
  if (!loginHome) return {};
  const abs = path.resolve(String(loginHome).replace(/^~/, home));
  if (abs === path.resolve(home, spec[1])) return {};
  return { [spec[0]]: abs };
}

// Worker pick order, agent-neutral: the freest, best-proven agents first.
// Rows are judge() results or bare id strings; `card` is an optional
// readScorecard() result (without it every record reads as "no reviews").
// Ranking: scorecard record (accept rate, then lower average tokens — the
// same keys rankAgents uses, minus its input-order tiebreak), then the
// lowest fullest-limit percent (`worst`; a missing reading sorts last, it
// can't prove room), then the free-models-only preference
// (LAUNCH[id].freeOnly or a row's own freeOnly flag — such an agent can't
// charge, so it wins ties), then id. A fallback row (judge()'s freeOnly
// verdict with no readable limits, marked fallback:true) ranks after every
// other agent — it is the last resort, never the first pick. A row with
// available:false gets no free-models boost. Fully deterministic: exact
// ties keep input order.
export function preferOrder(rows, card = null) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  const idOf = (r) => (typeof r === "string" ? r : r && r.id) || "";
  const open = (r) => typeof r !== "object" || r === null || r.available !== false;
  const worstOf = (r) => {
    const w = r && typeof r === "object" ? r.worst : NaN;
    return Number.isFinite(w) ? w : Infinity;
  };
  const freeOnly = (r) => open(r) && ((r !== null && typeof r === "object" && r.freeOnly === true) || LAUNCH[idOf(r)]?.freeOnly === true);
  const isFallback = (r) => open(r) && r !== null && typeof r === "object" && r.fallback === true;
  const record = new Map();
  if (card) for (const row of scoreRows(card)) record.set(row.agent, { rate: row.acceptRate ?? 0.7, tokens: row.avgTokens ?? Infinity });
  const recOf = (r) => record.get(idOf(r)) || { rate: 0.7, tokens: Infinity };
  return list.map((r, i) => ({ r, i })).sort((a, b) => {
    const fbA = isFallback(a.r) ? 1 : 0, fbB = isFallback(b.r) ? 1 : 0;
    if (fbA !== fbB) return fbA - fbB;
    const ra = recOf(a.r), rb = recOf(b.r);
    if (ra.rate !== rb.rate) return rb.rate - ra.rate;
    if (ra.tokens !== rb.tokens) return ra.tokens - rb.tokens;
    const wa = worstOf(a.r), wb = worstOf(b.r);
    if (wa !== wb) return wa - wb;
    const fa = freeOnly(a.r) ? 0 : 1, fb = freeOnly(b.r) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    const ia = String(idOf(a.r)), ib = String(idOf(b.r));
    if (ia !== ib) return ia < ib ? -1 : 1;
    return a.i - b.i;
  }).map((x) => x.r);
}

export const KILO_NOTE = "free models only; lowest-cost fallback";

// kilo bills per token on paid models: fail the job when its --format json
// stream shows a non-free model or any cost > 0 (bin/kilo-free.mjs costCheck).
// Only for agent "kilo" — every other agent returns null here by contract.
export function kiloPaidVerdict(outputText) {
  const bad = costCheck(outputText);
  return bad ? { fail: true, note: `kilo used a paid model or reported cost > 0: ${bad.reason}` } : null;
}

// The text Constance reviews: freebuff output can carry sponsor banners, so it
// goes through stripAds first (bin/freebuff-ads.mjs); every other agent's text
// is returned unchanged.
export function reviewText(agent, text) {
  return agent === "freebuff" ? stripAds(text) : text;
}
