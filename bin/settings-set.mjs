#!/usr/bin/env node
// Writes one panel setting to the plugin's own settings.json (in its state
// folder), never to shell.json.
// Usage: settings-set.mjs <key> <true|false>   |   settings-set.mjs hidden <agentId> <true|false>
//        |   settings-set.mjs volume <0-100>   |   settings-set.mjs order <id,id,...|reset>
//        |   settings-set.mjs maxCopies <1-20> [agent]   |   settings-set.mjs constanceMilk <0-100>
//        |   settings-set.mjs constanceBrain <claude|antigravity|grok|codex|copilot>   (alias: brain)
//        |   settings-set.mjs constanceBrainModel <id|empty>   |   settings-set.mjs constanceBrainConfirmed <true|false>
//        |   settings-set.mjs constancePlanPick <agent> <planId|empty>
//        |   settings-set.mjs constanceKeyringAgent <agent> <true|false>
//        |   settings-set.mjs constanceKeyringLogin <agent> <true|false>
//        |   settings-set.mjs constanceBrainUnsandboxed <json-array-of-agent-ids>
//        |   settings-set.mjs constanceClaudeWorker <true|false>
//        |   settings-set.mjs constanceSelfMerge|constanceAutoLand <true|false>
//        |   settings-set.mjs constanceLaneCost <0.01-0.5>   |   settings-set.mjs constanceMaxLanes <0-10>
//        |   settings-set.mjs constanceBrainEffort|constanceWorkerEffort <low|medium|high|xhigh|max|empty>
//        |   settings-set.mjs constancePhoneHosts <host.ts.net[,host2.ts.net]|empty>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { catalogIds } from "./catalog.mjs";
import { BRAINS } from "./constance-brain.mjs";
import { CAPS } from "./constance-ramp.mjs";
import { EFFORTS } from "./agy-headless.mjs";
import { isPhoneHost } from "./constance-phone.mjs";

export const ALLOWED = ["hideUninstalledAgents", "showUnusedModels", "resetAnimation", "resetSound", "autoOpenOnReset", "handoffNote", "angryRobot", "skipPermissions", "constancePractice", "constanceUseItOrLoseIt", "welcomeDismissed", "constanceFirstRunDone", "constanceClaudeWorker", "constanceDevinPlanQuota", "constanceSelfMerge", "constanceAutoLand", "constancePhone"];
export const CORE_IDS = ["claude", "antigravity", "grok", "codex", "copilot", "cursor", "opencode", "kimi", "kiro", "devin", "amp"];
// The catalog agents (agents-catalog.json) are real tabs too: they can be hidden and reordered like the rest.
export const AGENT_IDS = [...CORE_IDS, ...catalogIds()];

// The reset sound volume: an integer 0-100.
export function applyVolume(current, value) {
  const n = Number(value);
  if (!/^\d{1,3}$/.test(String(value)) || !Number.isInteger(n) || n < 0 || n > 100) throw new Error(`volume must be an integer 0-100: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, resetVolume: n };
}

// Constance's most copies of one agent at once: an integer 1-20 (20 is Constance's
// configured Devin ceiling, not Devin-confirmed; constance-ramp.mjs applies it). With an
// agent id the limit is per-agent in `constanceMaxCopiesByAgent` (only agents
// with a CAPS entry can run copies); without one it stays the shared
// `constanceMaxCopies` fallback.
export function applyMaxCopies(current, value, agent) {
  const n = Number(value);
  if (!/^\d{1,2}$/.test(String(value)) || !Number.isInteger(n) || n < 1 || n > 20) throw new Error(`maxCopies must be an integer 1-20: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  if (agent === undefined) return { ...base, constanceMaxCopies: n };
  const id = String(agent).trim();
  if (!Object.hasOwn(CAPS, id)) throw new Error(`agent can't run copies: ${agent}`);
  const byAgent = base.constanceMaxCopiesByAgent && typeof base.constanceMaxCopiesByAgent === "object" && !Array.isArray(base.constanceMaxCopiesByAgent) ? base.constanceMaxCopiesByAgent : {};
  return { ...base, constanceMaxCopiesByAgent: { ...byAgent, [id]: n } };
}

// Constance's Milk Opus slider (bin/constance-milk.mjs): an integer 0-100, clamped into
// range. The panel's slider only ever sends step-5 values; anything else integer is kept.
export function applyMilk(current, value) {
  const n = Number(value);
  if (!/^-?\d{1,3}$/.test(String(value)) || !Number.isInteger(n)) throw new Error(`constanceMilk must be an integer 0-100: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, constanceMilk: Math.min(100, Math.max(0, n)) };
}

// Constance's brain backend: one of constance-brain.mjs's BRAINS ids, trimmed and lower-cased.
export function applyBrain(base, value) {
  const chosen = String(value).trim().toLowerCase();
  if (!Object.hasOwn(BRAINS, chosen)) throw new Error(`constanceBrain must be one of ${Object.keys(BRAINS).join(", ")}: ${value}`);
  const current = base && typeof base === "object" && !Array.isArray(base) ? base : {};
  return { ...current, constanceBrain: chosen };
}

// Constance's brain model override: a model id or name, trimmed, one line, at
// most 120 chars. An empty value clears the override.
export function applyBrainModel(current, value) {
  const chosen = String(value ?? "").trim();
  if (/[\r\n]/.test(chosen)) throw new Error(`constanceBrainModel must be a single line: ${value}`);
  if (chosen.length > 120) throw new Error(`constanceBrainModel must be at most 120 characters: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  if (!chosen) {
    const next = { ...base };
    delete next.constanceBrainModel;
    return next;
  }
  return { ...base, constanceBrainModel: chosen };
}

// Constance's brain pick confirmation: a plain boolean; anything else is refused.
export function applyBrainConfirmed(current, value) {
  if (value !== "true" && value !== "false") throw new Error(`value must be true or false: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, constanceBrainConfirmed: value === "true" };
}

// The agents a plan pick may name: the ones whose plan limits the plugin reads.
export const PLAN_PICK_AGENTS = ["claude", "codex", "grok", "antigravity", "copilot"];

// Constance's per-agent plan pick: writes constancePlanPicks[agent] =
// { plan, at }, or deletes that agent's entry when the plan id is empty.
export function applyPlanPick(current, agent, planId) {
  const id = String(agent ?? "").trim().toLowerCase();
  if (!PLAN_PICK_AGENTS.includes(id)) throw new Error(`agent must be one of ${PLAN_PICK_AGENTS.join(", ")}: ${agent}`);
  const plan = String(planId ?? "").trim();
  if (/[\r\n]/.test(plan)) throw new Error(`plan id must be a single line: ${planId}`);
  if (plan.length > 120) throw new Error(`plan id must be at most 120 characters: ${planId}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const picks = base.constancePlanPicks && typeof base.constancePlanPicks === "object" && !Array.isArray(base.constancePlanPicks) ? base.constancePlanPicks : {};
  const nextPicks = { ...picks };
  if (plan) nextPicks[id] = { plan, at: Date.now() };
  else delete nextPicks[id];
  return { ...base, constancePlanPicks: nextPicks };
}

// The agents whose login lives in the desktop keyring (PROFILES `keyring: true`
// in bin/constance-sandbox.mjs). Naming one in settings.json
// `constanceKeyringAgents` lets it run sandboxed through the secrets-only D-Bus
// proxy — which can read EVERY keyring secret, so it is strictly opt-in.
export const KEYRING_AGENTS = ["copilot", "cursor", "antigravity"];

// Toggle one keyring agent in constanceKeyringAgents: on adds it once, off
// removes it, and an empty list deletes the key entirely.
export function applyKeyringAgent(current, agent, on) {
  const id = String(agent ?? "").trim().toLowerCase();
  if (!KEYRING_AGENTS.includes(id)) throw new Error(`agent must be one of ${KEYRING_AGENTS.join(", ")}: ${agent}`);
  if (on !== "true" && on !== "false") throw new Error(`value must be true or false: ${on}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const list = Array.isArray(base.constanceKeyringAgents) ? base.constanceKeyringAgents.filter((x) => typeof x === "string") : [];
  const next = on === "true" ? [...new Set([...list, id])] : list.filter((x) => x !== id);
  const out = { ...base };
  if (next.length) out.constanceKeyringAgents = next;
  else delete out.constanceKeyringAgents;
  return out;
}

// Toggle one agent's per-agent keyring login (constanceKeyringLogin, an object
// like {copilot: true}): the host reads only that agent's secret into a private
// job file, so the sandbox never sees the keyring. Off removes the key; an empty
// object deletes the setting.
export function applyKeyringLogin(current, agent, on) {
  const id = String(agent ?? "").trim().toLowerCase();
  if (!KEYRING_AGENTS.includes(id)) throw new Error(`agent must be one of ${KEYRING_AGENTS.join(", ")}: ${agent}`);
  if (on !== "true" && on !== "false") throw new Error(`value must be true or false: ${on}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const old = base.constanceKeyringLogin;
  const obj = old && typeof old === "object" && !Array.isArray(old) ? { ...old } : {};
  if (on === "true") obj[id] = true;
  else delete obj[id];
  const out = { ...base };
  if (Object.keys(obj).length) out.constanceKeyringLogin = obj;
  else delete out.constanceKeyringLogin;
  return out;
}

// The brains whose steps may run on the host, outside bubblewrap — the agents
// bin/constance-brain.mjs's BRAIN_NEEDS lists under constanceBrainUnsandboxed.
export const BRAIN_UNSANDBOXED_AGENTS = ["grok", "codex", "copilot"];

// Set constanceBrainUnsandboxed wholesale: `value` must be a JSON array of
// those agent ids (e.g. '["grok","codex"]'). Anything else throws; an empty
// array deletes the key.
export function applyBrainUnsandboxed(current, value) {
  let list;
  try { list = JSON.parse(String(value)); } catch { throw new Error(`constanceBrainUnsandboxed must be a JSON array of agent ids: ${value}`); }
  if (!Array.isArray(list)) throw new Error(`constanceBrainUnsandboxed must be a JSON array of agent ids: ${value}`);
  const ids = [...new Set(list.map((x) => String(x).trim().toLowerCase()))];
  const bad = ids.find((id) => !BRAIN_UNSANDBOXED_AGENTS.includes(id));
  if (bad !== undefined) throw new Error(`constanceBrainUnsandboxed agent must be one of ${BRAIN_UNSANDBOXED_AGENTS.join(", ")}: ${bad}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const out = { ...base };
  if (ids.length) out.constanceBrainUnsandboxed = ids;
  else delete out.constanceBrainUnsandboxed;
  return out;
}

// Constance's backlog-lane pacing cost (bin/constance-leverage.mjs reads
// constanceLaneCost): a float 0.01-0.5, the share of a session one extra
// lane is assumed to use. Anything outside the range or not a number throws.
export function applyLaneCost(current, value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0.01 || n > 0.5) throw new Error(`constanceLaneCost must be a number 0.01-0.5: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, constanceLaneCost: n };
}

// Constance's extra backlog lanes (constanceMaxLanes): an integer 0-10; 0
// means no extra lanes beyond the pace plan.
export function applyMaxLanes(current, value) {
  const n = Number(value);
  if (!/^\d{1,2}$/.test(String(value)) || !Number.isInteger(n) || n < 0 || n > 10) throw new Error(`constanceMaxLanes must be an integer 0-10: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, constanceMaxLanes: n };
}

// Constance's effort overrides for agy launches (constanceBrainEffort and
// constanceWorkerEffort): one of agy-headless.mjs's EFFORTS, trimmed and
// lower-cased. An empty value deletes the key = Auto (agy's own default).
export function applyEffort(current, key, value) {
  const chosen = String(value ?? "").trim().toLowerCase();
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const out = { ...base };
  if (!chosen) { delete out[key]; return out; }
  if (!EFFORTS.includes(chosen)) throw new Error(`${key} must be one of ${EFFORTS.join(", ")} or empty: ${value}`);
  out[key] = chosen;
  return out;
}

// Constance's phone-control Host allowlist (bin/constance-phone.mjs reads
// constancePhoneHosts at startup): a comma-separated list of exact *.ts.net
// names — no ports, no wildcards, nothing else. Duplicates and case fold to
// one lower-case entry; an empty value deletes the key.
export function applyPhoneHosts(current, value) {
  const items = String(value ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const bad = items.find((x) => !isPhoneHost(x));
  if (bad !== undefined) throw new Error(`constancePhoneHosts must be exact *.ts.net hostnames, comma-separated: ${bad}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const out = { ...base };
  const hosts = [...new Set(items.map((x) => x.toLowerCase()))];
  if (hosts.length) out.constancePhoneHosts = hosts;
  else delete out.constancePhoneHosts;
  return out;
}

// A tab the user hides stays hidden (by agent id) until they unhide it, even
// across uninstall/reinstall. Hiding an id twice, or unhiding one never hidden,
// is harmless.
export function applyHidden(current, id, hidden) {
  if (!AGENT_IDS.includes(id)) throw new Error(`unknown agent: ${id}`);
  if (hidden !== "true" && hidden !== "false") throw new Error(`value must be true or false: ${hidden}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const list = Array.isArray(base.hiddenAgents) ? base.hiddenAgents.filter((x) => AGENT_IDS.includes(x)) : [];
  const next = hidden === "true" ? [...new Set([...list, id])] : list.filter((x) => x !== id);
  return { ...base, hiddenAgents: next };
}

// The tab order: a comma-separated list of known agent ids, saved so it survives restarts.
// "reset" restores the default order (explicitly, so it also overrides a tabOrder set in shell.json).
export const DEFAULT_ORDER = AGENT_IDS;   // the eleven core agents first, then the catalog agents, "and the rest" at the end
export function applyOrder(current, csv) {
  const ids = csv === "reset" ? DEFAULT_ORDER : String(csv || "").split(",").map((x) => x.trim()).filter(Boolean);
  const bad = ids.find((x) => !AGENT_IDS.includes(x));
  if (bad || ids.length === 0 || new Set(ids).size !== ids.length) throw new Error(`order must be distinct known agent ids: ${csv}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, tabOrder: ids };
}

export function applySetting(current, key, value) {
  if (!ALLOWED.includes(key)) throw new Error(`unknown setting: ${key}`);
  if (value !== "true" && value !== "false") throw new Error(`value must be true or false: ${value}`);
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, [key]: value === "true" };
}

// Serialize the read-modify-write below: two invocations at once (the panel's
// slider and a switch, say) must not both read the same settings.json and have
// the second rename silently drop the first one's key. The lock is a small
// O_EXCL file next to settings.json holding this process's pid; it is stale
// only when that pid is dead (same rule as bin/constance-mergelock.mjs: a lock
// that is merely old is still held). A lock whose pid can't be read yet is
// given a grace period — the holder creates the file a moment before writing
// its pid.
const LOCK_WAIT_MS = 5000;
const LOCK_POLL_MS = 10;
const LOCK_NO_PID_MS = 2000;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

// True while the lock at `path` is really held: a live pid, or a file too
// fresh to have recorded its pid yet. False when it is stale or already gone.
function lockHeld(path) {
  let holder = 0;
  try { holder = Number(fs.readFileSync(path, "utf8").trim()) || 0; } catch { return false; }
  if (holder > 0) return pidAlive(holder);
  try { return Date.now() - fs.statSync(path).mtimeMs <= LOCK_NO_PID_MS; } catch { return false; }
}

function acquireLock(lock) {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx", 0o600);
      try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (lockHeld(lock)) {
        if (Date.now() > until) throw new Error("settings.json is locked by another settings-set");
        sleepSync(LOCK_POLL_MS);
        continue;
      }
      // Stale: take it over by renaming the corpse aside first — rename(2)
      // moves exactly one path, so two waiters can never both believe they
      // broke the same lock (same trick as constance-mergelock.mjs).
      const aside = `${lock}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        fs.renameSync(lock, aside);
      } catch (e2) {
        if (e2.code === "ENOENT") continue;   // another contender moved it first
        throw e2;
      }
      // The path may have changed hands between the stale check and the
      // rename: what we moved could be a fresh, live lock. Put it back if
      // `lock` is still free; otherwise it stays at `aside` as litter —
      // never deleted, and its owner's release check reads `lock`, so it
      // won't remove the new holder's lock either way.
      if (lockHeld(aside)) {
        if (!fs.existsSync(lock)) { try { fs.renameSync(aside, lock); } catch {} }
      } else {
        try { fs.unlinkSync(aside); } catch {}
      }
      continue;
    }
  }
}

function releaseLock(lock) {
  // Only remove our own lock: a stale break could have replaced it already.
  let holder = 0;
  try { holder = Number(fs.readFileSync(lock, "utf8").trim()) || 0; } catch { return; }
  if (holder === process.pid) { try { fs.unlinkSync(lock); } catch {} }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const dir = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "omarchy", "agent-usage-tabs");
  const file = path.join(dir, "settings.json");
  const lock = `${file}.lock`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    acquireLock(lock);
  } catch (e) { console.error(e.message); process.exit(1); }
  let failed = false;
  try {
    let current = {}; try { current = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    const next = process.argv[2] === "hidden" ? applyHidden(current, process.argv[3], process.argv[4])
      : process.argv[2] === "order" ? applyOrder(current, process.argv[3])
      : process.argv[2] === "volume" ? applyVolume(current, process.argv[3])
      : process.argv[2] === "maxCopies" ? applyMaxCopies(current, process.argv[3], process.argv[4])
      : process.argv[2] === "constanceMilk" || process.argv[2] === "milk" ? applyMilk(current, process.argv[3])
      : process.argv[2] === "constanceBrain" || process.argv[2] === "brain" ? applyBrain(current, process.argv[3])
      : process.argv[2] === "constanceBrainModel" ? applyBrainModel(current, process.argv[3])
      : process.argv[2] === "constanceBrainConfirmed" ? applyBrainConfirmed(current, process.argv[3])
      : process.argv[2] === "constancePlanPick" ? applyPlanPick(current, process.argv[3], process.argv[4])
      : process.argv[2] === "constanceKeyringAgent" ? applyKeyringAgent(current, process.argv[3], process.argv[4])
      : process.argv[2] === "constanceKeyringLogin" ? applyKeyringLogin(current, process.argv[3], process.argv[4])
      : process.argv[2] === "constanceBrainUnsandboxed" ? applyBrainUnsandboxed(current, process.argv[3])
      : process.argv[2] === "constanceLaneCost" ? applyLaneCost(current, process.argv[3])
      : process.argv[2] === "constanceMaxLanes" ? applyMaxLanes(current, process.argv[3])
      : process.argv[2] === "constanceBrainEffort" || process.argv[2] === "constanceWorkerEffort" ? applyEffort(current, process.argv[2], process.argv[3])
      : process.argv[2] === "constancePhoneHosts" ? applyPhoneHosts(current, process.argv[3])
      : applySetting(current, process.argv[2], process.argv[3]);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) { console.error(e.message); failed = true; }
  finally { releaseLock(lock); }
  if (failed) process.exit(1);
}
