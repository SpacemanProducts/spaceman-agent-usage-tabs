// Constance doctor: a plain-words setup check for the agents she may hand
// work to. Pure functions — every probe is injected, so tests need no real
// CLI, no network and no real home folder.
//
// doctor(probes) -> rows, one per agent:
//   { agent, checks: [{ name, ok, detail, fix, reason, next }], ok }
// `ok` is true (passed), false (failed — `fix` says exactly what to do) or
// "grey" (couldn't tell — `detail` always says why). A row's `ok` is false
// only when a check definitively failed; grey never fails a row.
// Every non-ok check also carries `reason` (one plain-words reason, from
// constance-reasons.mjs's table where a key fits) and `next` (one plain next
// step — the table's `next`, the check's `fix`, or a generic re-run line).
//
// formatReport(rows) renders rows as plain text and ALWAYS passes the result
// through redact(), so the report is safe to paste anywhere. redact(text)
// strips tokens, email addresses and /home/<user> prefixes.
//
// Install and sign-in fixes come from what the repo already documents:
// fixes.js (official install/login commands, checked 2026-11-22) and the
// README sign-in table. Where the repo has no command (Kilo's install), the
// fix says "see the agent's docs" rather than guessing a package name.
import { reasonFor } from "./constance-reasons.mjs";
import { KEYRING_SWITCHES } from "./constance-sandbox.mjs";
import { networkFailure } from "./constance-doctor-probes.mjs";

// The agents Constance may use, with the binary each probe keys on.
// antigravity's CLI binary is `agy`; every other id is its own binary.
export const AGENTS = [
  { id: "claude",      bin: "claude",   name: "Claude Code" },
  { id: "codex",       bin: "codex",    name: "Codex" },
  { id: "grok",        bin: "grok",     name: "Grok" },
  { id: "antigravity", bin: "agy",      name: "Antigravity" },
  { id: "copilot",     bin: "copilot",  name: "Copilot" },
  { id: "devin",       bin: "devin",    name: "Devin" },
  { id: "kilo",        bin: "kilo",     name: "Kilo Code" },
];

// The exact fix under each failing check, from fixes.js and the README
// sign-in table. Kilo's install has no command anywhere in the repo
// (docs/agents-freebuff-kilo.md), so it points at the docs instead.
const FIX = {
  claude: {
    install: "Install it: curl -fsSL https://claude.ai/install.sh | bash",
    signin: "Sign in: run `claude auth login` in a terminal",
  },
  codex: {
    install: "Install it: curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    signin: "Sign in: run `codex login` in a terminal",
  },
  grok: {
    install: "Install it: curl -fsSL https://x.ai/cli/install.sh | bash",
    signin: "Sign in: run `grok login` in a terminal",
  },
  antigravity: {
    install: "Install it: curl -fsSL https://antigravity.google/cli/install.sh | bash",
    signin: "Sign in: run `agy` once and finish the sign-in it opens",
  },
  copilot: {
    install: "Install it: curl -fsSL https://gh.io/copilot-install | bash",
    signin: "Sign in: run `copilot login` in a terminal (`gh auth login` too, for the usage numbers)",
  },
  devin: {
    install: "Install it: curl -fsSL https://cli.devin.ai/install.sh | bash",
    signin: "Sign in: run `devin auth login` in a terminal",
  },
  kilo: {
    install: "Install it: see the agent's docs (the Kilo Code CLI)",
    signin: "Sign in: run `kilo auth login` in a terminal",
  },
};

// Failures with no per-agent command become a plain step.
const LIMITS_FIX = "Fix the sign-in problem above first, then re-run the usage collector so fresh numbers are recorded";
// The sandbox fix follows the probe's reason: a missing bubblewrap is a
// package install; a key-login agent is a settings opt-in (or the dbus proxy).
function sandboxFix(why) {
  const w = String(why || "");
  if (/xdg-dbus-proxy/.test(w)) return "Install xdg-dbus-proxy: sudo pacman -S xdg-dbus-proxy";
  if (/keyring/i.test(w)) return "Allow it in settings.json `constanceKeyringAgents` (the keyring proxy needs xdg-dbus-proxy too: sudo pacman -S xdg-dbus-proxy)";
  return "Install bubblewrap: sudo pacman -S bubblewrap";
}

const fixFor = (id, kind) => (FIX[id] ? FIX[id][kind] : "see the agent's docs");

// Fallback next steps so every non-ok line carries one even when no
// reasons-table key fits: grey means "couldn't tell" (Constance retries the
// reading by itself), fail falls back to the check's own `fix` command.
const GREY_NEXT = "re-run `constance doctor` to check again; Constance retries the reading by itself";
const FAIL_NEXT = "fix the problem above, then re-run `constance doctor`";

// { reason, next } for a non-ok line from a constance-reasons.mjs table key
// (reasonFor fills {agent}/{pct}/{setting}); null when no key fits, so the
// caller's inline detail/fix become the plain reason and next step.
function explain(key, agent, vars) {
  const rr = key ? reasonFor(key, { agent: agent.name || agent.id, ...(vars || {}) }) : null;
  return rr ? { reason: rr.reason, next: rr.next || "" } : null;
}

// The table key a probe's `why` text implies for sign-in-ish checks, or null.
// Network markers win over everything (a timeout mid-login is a network
// problem, not an expired login); "expired" splits signin-needed into
// signin-expired. The bare word "network" never matches — see
// networkFailure() in constance-doctor-probes.mjs.
function authKey(why) {
  const w = String(why || "");
  if (!w.trim()) return null;
  if (networkFailure(w)) return "network";
  if (/expired/i.test(w)) return "signin-expired";
  if (/keyring|locked|no saved/i.test(w)) return "keyring-locked";
  return null;
}

// Grey checks only get the self-evident keys: a grey line means "couldn't
// tell", so signin-needed/keyring-locked (which claim a definite state)
// would be wrong there.
function greyKey(why) {
  const w = String(why || "");
  if (!w.trim()) return null;
  if (networkFailure(w)) return "network";
  if (/expired/i.test(w)) return "signin-expired";
  return null;
}

const pctIn = (w) => {
  const m = String(w).match(/(\d{1,3})\s*%/);
  return m ? Number(m[1]) : null;
};

// The table key for a limits-read failure. A reported percent near a limit
// ("hit its weekly limit — 97% used") is a limit problem, not a read problem;
// sign-in and keyring text maps to those keys; anything else is cant-read.
function limitsExplain(agent, why) {
  const w = String(why || "");
  const ak = authKey(w);
  if (ak) return explain(ak, agent);
  const pct = pctIn(w);
  if (pct !== null && /limit|cap|quota|meter|window/i.test(w)) {
    if (pct >= 100 || /\bhit|exhaust|reach|wall|full\b/i.test(w)) return explain("limit-hit", agent, { pct });
    // No reset time reaches the doctor probes, so limit-pct gets judge()'s
    // no-reset fallback: "" + " after the reset" — never a dangling "after".
    if (pct >= 85) return explain("limit-pct", agent, { pct, reset: "", after: " after the reset" });
  }
  if (/sign|login|log in|auth|token|credential|not signed/i.test(w)) return explain("signin-needed", agent);
  return explain("cant-read", agent);
}

// The table key for a sandbox refusal. xdg-dbus-proxy missing is a broken
// sandbox (sandbox-missing); a locked/empty keyring is keyring-locked; the
// keyring opt-in message means the owner hasn't turned the switch on
// (keyring-optin, naming the exact Settings switch); everything else is a
// sandbox that can't run the agent (sandbox-missing).
function sandboxExplain(agent, why) {
  const w = String(why || "");
  if (/xdg-dbus-proxy/.test(w)) return explain("sandbox-missing", agent);
  if (/keyring/i.test(w)) {
    if (/locked|no saved|unlock/i.test(w)) return explain("keyring-locked", agent);
    const sw = KEYRING_SWITCHES[agent.id];
    return explain("keyring-optin", agent, { setting: sw?.safer || sw?.keyring || agent.name || agent.id });
  }
  return explain("sandbox-missing", agent);
}

// Calls one injected probe. A missing probe or a throw is reported as
// { missing } / { error } so the check can go grey instead of crashing.
function probe(probes, name, ...args) {
  const fn = probes && probes[name];
  if (typeof fn !== "function") return { missing: true };
  try { return { value: fn(...args) }; }
  catch (e) { return { error: e }; }
}

// `ex` is an explain() result ({reason,next}); without one the check's own
// detail/fix become the plain reason and next step, so a non-ok line always
// carries both.
const grey = (name, why, fix = "", ex = null) => ({
  name, ok: "grey", detail: why || "unknown", fix,
  reason: ex?.reason || why || "unknown",
  next: ex?.next || GREY_NEXT,
});
const pass = (name, detail = "") => ({ name, ok: true, detail, fix: "", reason: "", next: "" });
const fail = (name, detail, fix, ex = null) => ({
  name, ok: false, detail: detail || "failed", fix,
  reason: ex?.reason || detail || "failed",
  next: ex?.next || fix || FAIL_NEXT,
});

function checkInstalled(probes, agent) {
  const p = probe(probes, "which", agent.bin);
  if (p.missing) return grey("installed", "which probe not provided");
  if (p.error) return grey("installed", `which failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  return p.value ? pass("installed", String(p.value)) : fail("installed", "not on PATH", fixFor(agent.id, "install"), explain("not-installed", agent));
}

function checkVersion(probes, agent, installed) {
  if (installed.ok !== true) return grey("version", installed.ok === false ? "not installed" : "install status unknown", "",
    installed.ok === false ? explain("not-installed", agent) : explain(greyKey(installed.detail), agent));
  const p = probe(probes, "version", agent.bin);
  if (p.missing) return grey("version", "version probe not provided");
  if (p.error) return grey("version", `version failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const v = typeof p.value === "string" ? p.value.trim() : "";
  return v ? pass("version", v) : fail("version", "no version reported", fixFor(agent.id, "install"));
}

function checkSignedIn(probes, agent) {
  const p = probe(probes, "signedIn", agent.id);
  if (p.missing) return grey("signed in", "signedIn probe not provided");
  if (p.error) return grey("signed in", `signedIn failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.ok === true) return pass("signed in", r.why || "signed in");
  if (r.ok === false) return fail("signed in", r.why || "not signed in", fixFor(agent.id, "signin"),
    explain(authKey(r.why) || "signin-needed", agent));
  return grey("signed in", r.why || "unknown", "", explain(greyKey(r.why), agent));
}

function checkLimits(probes, agent) {
  const p = probe(probes, "limits", agent.id);
  if (p.missing) return grey("limits readable", "limits probe not provided");
  if (p.error) return grey("limits readable", `limits failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.readable === true) return pass("limits readable", r.why || "readable");
  if (r.readable === false) return fail("limits readable", r.why || "not readable", LIMITS_FIX, limitsExplain(agent, r.why));
  return grey("limits readable", r.why || "unknown", "", explain(greyKey(r.why), agent));
}

function checkPlan(probes, agent) {
  const p = probe(probes, "plan", agent.id);
  if (p.missing) return grey("plan", "plan probe not provided");
  if (p.error) return grey("plan", `plan failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const r = p.value && typeof p.value === "object" ? p.value : {};
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : "";
  if (name) return pass("plan", name);
  // Never guess a plan: no name is grey, with the probe's reason when it gave one.
  return grey("plan", r.why ? `unknown — ${r.why}` : "unknown");
}

function checkModels(probes, agent) {
  const p = probe(probes, "models", agent.id);
  if (p.missing) return grey("models", "models probe not provided");
  if (p.error) return grey("models", `models failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const r = p.value && typeof p.value === "object" ? p.value : {};
  const count = r.count;
  if (typeof count === "number" && Number.isFinite(count) && count > 0) {
    return pass("models", `${count} model${count === 1 ? "" : "s"}`);
  }
  if (count === 0) return grey("models", r.why ? `0 models reported — ${r.why}` : "0 models reported");
  return grey("models", r.why ? `unknown — ${r.why}` : "unknown");
}

function checkSandbox(probes, agent) {
  const p = probe(probes, "sandbox", agent.id);
  if (p.missing) return grey("sandbox ready", "sandbox probe not provided");
  if (p.error) return grey("sandbox ready", `sandbox failed: ${p.error.message || p.error}`, "", explain(greyKey(p.error.message || p.error), agent));
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.ready === true) return pass("sandbox ready", r.why || "ready");
  if (r.ready === false) return fail("sandbox ready", r.why || "not ready", sandboxFix(r.why), sandboxExplain(agent, r.why));
  return grey("sandbox ready", r.why || "unknown", "", explain(greyKey(r.why), agent));
}

// One row per agent in AGENTS. `probes` is injected:
//   which(bin)      -> path | null
//   version(bin)    -> string | null
//   signedIn(id)    -> { ok, why }
//   limits(id)      -> { readable, why }
//   plan(id)        -> { name | null, why }
//   models(id)      -> { count, why }
//   sandbox(id)     -> { ready, why }
export function doctor(probes = {}) {
  return AGENTS.map((agent) => {
    const installed = checkInstalled(probes, agent);
    const checks = [
      installed,
      checkVersion(probes, agent, installed),
      checkSignedIn(probes, agent),
      checkLimits(probes, agent),
      checkPlan(probes, agent),
      checkModels(probes, agent),
      checkSandbox(probes, agent),
    ];
    return { agent: agent.id, checks, ok: checks.every((c) => c.ok !== false) };
  });
}

// Removes anything that looks like a secret or private path so a report is
// safe to share: emails, /home/<user> prefixes, JWTs, well-known token
// prefixes (sk-…, ghp_…, ya29.…) and long unbroken base64/hex runs.
export function redact(text) {
  let s = String(text ?? "");
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  s = s.replace(/\/home\/[^/\s]+/g, "~");
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]");
  s = s.replace(/\b(?:sk|gh[pousr]|xox[baprs]|glpat)-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
  s = s.replace(/\b(?:gh[pousr]|xox[baprs]|glpat)_[A-Za-z0-9_-]{16,}\b/g, "[redacted]");
  s = s.replace(/\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, "[redacted]");
  s = s.replace(/\bya29\.[A-Za-z0-9_-]+/g, "[redacted]");
  // Long unbroken runs of hex or base64/base64url characters are tokens or
  // keys far more often than prose. 32+ hex chars, 40+ base64 chars.
  s = s.replace(/(?<![0-9a-fA-F])[0-9a-fA-F]{32,}(?![0-9a-fA-F])/g, "[redacted]");
  s = s.replace(/(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_=-])/g, "[redacted]");
  return s;
}

const TAG = { true: " ok ", false: "FAIL", grey: "  ? " };

// Plain-text report. Always redacted — details can carry paths, versions or
// whatever a probe happened to return.
export function formatReport(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const names = new Map(AGENTS.map((a) => [a.id, a.name]));
  const lines = ["Constance doctor — agent setup check", ""];
  for (const row of list) {
    const checks = Array.isArray(row?.checks) ? row.checks : [];
    const failed = checks.filter((c) => c.ok === false).length;
    const unknown = checks.filter((c) => c.ok === "grey").length;
    const label = names.get(row?.agent) ? `${row.agent} (${names.get(row.agent)})` : String(row?.agent ?? "?");
    const state = failed ? `${failed} check${failed === 1 ? "" : "s"} failed` : unknown ? `${unknown} unknown` : "all checks pass";
    lines.push(`${label} — ${state}`);
    for (const c of checks) {
      const tag = TAG[c.ok] || TAG.grey;
      lines.push(`  [${tag}] ${c.name}${c.detail ? " — " + c.detail : ""}`);
      if (c.ok === false && c.fix) lines.push(`         fix: ${c.fix}`);
      if (c.ok !== true && c.next) lines.push(`         → next step: ${c.next}`);
    }
    lines.push("");
  }
  return redact(lines.join("\n"));
}
