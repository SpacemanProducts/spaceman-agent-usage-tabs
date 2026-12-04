// Constance doctor probes: the real implementations behind
// bin/constance-doctor.mjs's doctor(). Read-only and offline — `which` only
// stats PATH entries, `version` runs `<bin> --version` through the injected
// runner with a 5 s cap, and the data probes read the agent's record from the
// data.json the caller passes in (never the network, never a credential
// file: records carry ids, booleans and plain status strings only). A probe
// that can't tell returns doctor's grey shape ({ ok: null } / { readable:
// null } / name: "" / ready: null) with a plain `why` — nothing is guessed.
//
//   realProbes({ home, data, settings, which, run }) ->
//     { which(bin), version(bin), signedIn(id), limits(id), plan(id),
//       models(id), sandbox(id) }
//
// `home` is the user's home folder (default os.homedir()); it only widens the
// default PATH search with ~/.local/bin. `data` may be data.json itself
// ({ agents: [...] }), the agents array, or an { id: record } /
// { agents: { id: record } } map — the same shapes plan-signals' detectAll()
// accepts. `settings` is the parsed settings.json (or its JSON text); only
// `constanceKeyringAgents` is read, for the sandbox probe. `which`/`run` are
// injectable so tests need no real CLI: which(bin) -> path | null,
// run(bin, args) -> spawnSync-shaped { status, stdout, ... } or a plain
// stdout string.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { sandboxProblem } from "./constance-sandbox.mjs";

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");

// A probe/record text that failed because the network did, not because the
// agent did. Same markers as constance-agents.mjs's networkReading() — keep
// in sync. The bare word "network" is NOT enough: "provider network policy"
// or a model named "network-pro" is ordinary text, so it only counts next to
// a failure word (or inside the parenthesised "(network)" the collectors
// write, e.g. "Limits unavailable (network).").
const NETWORK_MARKERS = [
  /EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EHOSTUNREACH|ENETUNREACH/i,
  /timed?\s*out|timeout/i,
  /unavailable right now/i,
  /fetch failed|failed to fetch|network request failed|getaddrinfo/i,
  /\bnetwork\b[^.\n]{0,50}?\b(?:down|fail|failed|failure|error|unreachable|unavailable|refused|reset|offline)\b/i,
  /\b(?:down|fail|failed|failure|error|unreachable|unavailable|refused|reset|offline)\b[^.\n]{0,50}?\bnetwork\b/i,
  /\(\s*network\s*\)/i,
];
export function networkFailure(text) {
  const t = String(text || "");
  return t.trim() !== "" && NETWORK_MARKERS.some((re) => re.test(t));
}

// The agent's data.json record, wherever `data` keeps it.
function recordOf(data, id) {
  if (!data || typeof data !== "object") return null;
  if (Array.isArray(data)) return data.find((a) => a && a.id === id) || null;
  const agents = data.agents;
  if (Array.isArray(agents)) return agents.find((a) => a && a.id === id) || null;
  if (agents && typeof agents === "object" && !Array.isArray(agents)) return agents[id] || null;
  const rec = data[id];
  return rec && typeof rec === "object" && !Array.isArray(rec) ? rec : null;
}

// Default which: the binary's PATH dirs, plus ~/.local/bin (where Omarchy
// installs the agent CLIs when PATH doesn't already cover it). A hit must be
// an executable regular file — a directory or a non-executable file doesn't
// count, same rule as bin/installed.mjs.
function defaultWhich(bin, home) {
  const dirs = [...new Set(
    [...(process.env.PATH || "").split(":"), path.join(home, ".local", "bin")].filter(Boolean),
  )];
  for (const d of dirs) {
    const p = path.join(d, bin);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

// Default run: spawnSync with a 5 s cap, stdout captured, stderr ignored.
// A timeout or spawn error comes back as { error } — version() reads that as
// failure. Never throws.
function defaultRun(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
  return { status: r.status, stdout: String(r.stdout || ""), error: r.error || null };
}

// `<bin> --version` -> its first stdout line, or null on any failure (spawn
// error, non-zero exit, timeout, empty output). Only the first line survives.
function versionOf(bin, run) {
  let r;
  try { r = run(bin, ["--version"]); } catch { return null; }
  if (r && typeof r === "object") {
    if (r.error) return null;
    if (typeof r.status === "number" && r.status !== 0) return null;
  }
  const out = typeof r === "string" ? r : String(r?.stdout ?? "");
  const first = out.split("\n", 1)[0].trim();
  return first || null;
}

// How long ago `at` (ms epoch) was, in plain words; "" when there is no
// usable timestamp. Never guesses: a missing or non-numeric `at` says nothing.
function agoOf(at) {
  const t = Number(at);
  if (!Number.isFinite(t) || t <= 0) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

// One renewal attempt ({ at, result, detail }) as a plain phrase. Only the
// results the collector writes are named; anything else is quoted back
// verbatim rather than guessed at.
const RENEWAL_WORD = {
  fresh: "still fresh",
  renewed: "renewed",
  "still-expired": "still expired",
  failed: "failed",
};
function renewalAttempt(a) {
  const result = str(a?.result);
  const ago = agoOf(a?.at);
  const when = ago ? ` ${ago}` : "";
  const detail = str(a?.detail);
  const tail = detail ? `: ${detail}` : "";
  if (result === "no-cli") return `no claude CLI found${tail}`;
  if (result === "no-login") return `no Claude login found${tail}`;
  const word = RENEWAL_WORD[result];
  if (word) return `${word}${when}${tail}`;
  if (!result) return "recorded but unreadable";
  return `unrecognized result "${result}"${when}${tail}`;
}

// Claude's last login-renewal attempt from the record's loginRenew field, as
// one plain line ("renewed 12 min ago", "failed 3 min ago: <detail>", "no
// Claude login found", "none recorded"). null for every other agent and for
// a missing record — doctor's Claude sign-in row is the only place this is
// shown, and only Claude's collector writes loginRenew.
function renewalOf(rec, id) {
  if (id !== "claude" || !rec) return null;
  const lr = rec.loginRenew;
  if (lr == null) return "none recorded";
  if (typeof lr !== "object" || Array.isArray(lr)) return "recorded but unreadable";
  if (str(lr.result) === "cooldown") {
    const last = lr.lastAttempt && typeof lr.lastAttempt === "object" && !Array.isArray(lr.lastAttempt) ? lr.lastAttempt : null;
    return last ? `cooldown — last attempt ${renewalAttempt(last)}` : "renewal on cooldown";
  }
  return renewalAttempt(lr);
}

// { ok: true|false|null, why } — null is doctor's grey "couldn't tell".
// For Claude the why also carries the last sign-in renewal line, which is
// how it reaches doctor's "signed in" row detail (constance-doctor.mjs reads
// this probe's why verbatim and can't be changed for a new field).
function signedInOf(rec, id) {
  let r;
  if (!rec) r = { ok: null, why: `no data.json record for ${id}` };
  else if (rec.signedIn === true) r = { ok: true, why: "signed in" };
  else if (rec.signedIn === false)
    r = { ok: false, why: str(rec.status) || str(rec.cantRead) || "not signed in" };
  else r = { ok: null, why: "sign-in state unknown — data.json doesn't report one" };
  const renewal = renewalOf(rec, id);
  if (renewal) r.why = `${r.why} — last sign-in renewal: ${renewal}`;
  return r;
}

// { readable: true|false|null, why }.
function limitsOf(rec, id) {
  if (!rec) return { readable: null, why: `no data.json record for ${id}` };
  if (str(rec.cantRead)) return { readable: false, why: str(rec.cantRead) };
  if (str(rec.unsure)) return { readable: null, why: str(rec.unsure) };
  const n = Array.isArray(rec.limits) ? rec.limits.length : 0;
  if (n > 0) return { readable: true, why: `${n} limit${n === 1 ? "" : "s"} reported` };
  if (rec.signedIn === false) return { readable: false, why: "not signed in — nothing to read" };
  return { readable: null, why: "data.json reports no limits" };
}

// { name, why } — name stays "" (grey) whenever the record doesn't carry one;
// a plan is never guessed.
function planOf(rec, id) {
  if (!rec) return { name: "", why: `no data.json record for ${id}` };
  // The collector's plan detection (planDetect) wins: a known plan by name,
  // or its own reason when the tier can't be told. Never guessed.
  const pd = rec.planDetect && typeof rec.planDetect === "object" ? rec.planDetect : null;
  if (pd && pd.known === true && (str(pd.name) || str(pd.plan))) return { name: str(pd.name) || str(pd.plan), why: pd.pickedByYou ? "picked by you" : "" };
  if (pd && str(pd.why)) return { name: "", why: str(pd.why) };
  const plan = str(rec.plan);
  if (plan) return { name: plan, why: "" };
  if (rec.usageType === "byok_no_limits") return { name: "", why: "bring-your-own-key agent — no plan is reported" };
  if (rec.signedIn === false) return { name: "", why: "not signed in, so no plan was read" };
  if (str(rec.cantRead)) return { name: "", why: str(rec.cantRead) };
  if (rec.catalog) return { name: "", why: str(rec.planNote) || "its usage record carries no plan name" };
  return { name: "", why: "the collector reported no plan" };
}

// { count, why } — count is the models list length; 0 (or missing) greys.
function modelsOf(rec, id) {
  if (!rec) return { count: 0, why: `no data.json record for ${id}` };
  const models = Array.isArray(rec.models) ? rec.models : null;
  if (models && models.length) return { count: models.length, why: "" };
  return { count: 0, why: models ? "0 models recorded" : "data.json has no models list" };
}

// { ready, why } — ready only when constance-sandbox's sandboxProblem() has
// no objection for this agent under the owner's keyring opt-ins.
function sandboxOf(id, keyringAgents) {
  try {
    const problem = sandboxProblem(id, keyringAgents);
    return problem ? { ready: false, why: problem } : { ready: true, why: "ready" };
  } catch (e) {
    return { ready: null, why: `couldn't check: ${String(e?.message || e)}` };
  }
}

// settings.constanceKeyringAgents as a string list ([] when absent or the
// settings weren't an object / JSON text).
function keyringList(settings) {
  let s = settings;
  if (typeof s === "string") { try { s = JSON.parse(s); } catch { s = null; } }
  const v = s && typeof s === "object" ? s.constanceKeyringAgents : null;
  return Array.isArray(v) ? v.map(String) : [];
}

export function realProbes({ home = os.homedir(), data = null, settings = {}, which = null, run = null } = {}) {
  const find = typeof which === "function" ? which : (bin) => defaultWhich(bin, home);
  const exec = typeof run === "function" ? run : defaultRun;
  const record = (id) => recordOf(data, id);
  const keyring = keyringList(settings);
  return {
    which: (bin) => find(bin) || null,
    version: (bin) => versionOf(bin, exec),
    signedIn: (id) => signedInOf(record(id), id),
    limits: (id) => limitsOf(record(id), id),
    plan: (id) => planOf(record(id), id),
    models: (id) => modelsOf(record(id), id),
    sandbox: (id) => sandboxOf(id, keyring),
  };
}
