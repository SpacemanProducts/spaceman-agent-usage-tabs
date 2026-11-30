// Constance doctor: a plain-words setup check for the agents she may hand
// work to. Pure functions — every probe is injected, so tests need no real
// CLI, no network and no real home folder.
//
// doctor(probes) -> rows, one per agent:
//   { agent, checks: [{ name, ok, detail, fix }], ok }
// `ok` is true (passed), false (failed — `fix` says exactly what to do) or
// "grey" (couldn't tell — `detail` always says why). A row's `ok` is false
// only when a check definitively failed; grey never fails a row.
//
// formatReport(rows) renders rows as plain text and ALWAYS passes the result
// through redact(), so the report is safe to paste anywhere. redact(text)
// strips tokens, email addresses and /home/<user> prefixes.
//
// Install and sign-in fixes come from what the repo already documents:
// fixes.js (official install/login commands, checked 2026-11-22) and the
// README sign-in table. Where the repo has no command (Kilo's install), the
// fix says "see the agent's docs" rather than guessing a package name.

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

// Calls one injected probe. A missing probe or a throw is reported as
// { missing } / { error } so the check can go grey instead of crashing.
function probe(probes, name, ...args) {
  const fn = probes && probes[name];
  if (typeof fn !== "function") return { missing: true };
  try { return { value: fn(...args) }; }
  catch (e) { return { error: e }; }
}

const grey = (name, why, fix = "") => ({ name, ok: "grey", detail: why || "unknown", fix });
const pass = (name, detail = "") => ({ name, ok: true, detail, fix: "" });
const fail = (name, detail, fix) => ({ name, ok: false, detail: detail || "failed", fix });

function checkInstalled(probes, agent) {
  const p = probe(probes, "which", agent.bin);
  if (p.missing) return grey("installed", "which probe not provided");
  if (p.error) return grey("installed", `which failed: ${p.error.message || p.error}`);
  return p.value ? pass("installed", String(p.value)) : fail("installed", "not on PATH", fixFor(agent.id, "install"));
}

function checkVersion(probes, agent, installed) {
  if (installed.ok !== true) return grey("version", installed.ok === false ? "not installed" : "install status unknown");
  const p = probe(probes, "version", agent.bin);
  if (p.missing) return grey("version", "version probe not provided");
  if (p.error) return grey("version", `version failed: ${p.error.message || p.error}`);
  const v = typeof p.value === "string" ? p.value.trim() : "";
  return v ? pass("version", v) : fail("version", "no version reported", fixFor(agent.id, "install"));
}

function checkSignedIn(probes, agent) {
  const p = probe(probes, "signedIn", agent.id);
  if (p.missing) return grey("signed in", "signedIn probe not provided");
  if (p.error) return grey("signed in", `signedIn failed: ${p.error.message || p.error}`);
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.ok === true) return pass("signed in", r.why || "signed in");
  if (r.ok === false) return fail("signed in", r.why || "not signed in", fixFor(agent.id, "signin"));
  return grey("signed in", r.why || "unknown");
}

function checkLimits(probes, agent) {
  const p = probe(probes, "limits", agent.id);
  if (p.missing) return grey("limits readable", "limits probe not provided");
  if (p.error) return grey("limits readable", `limits failed: ${p.error.message || p.error}`);
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.readable === true) return pass("limits readable", r.why || "readable");
  if (r.readable === false) return fail("limits readable", r.why || "not readable", LIMITS_FIX);
  return grey("limits readable", r.why || "unknown");
}

function checkPlan(probes, agent) {
  const p = probe(probes, "plan", agent.id);
  if (p.missing) return grey("plan", "plan probe not provided");
  if (p.error) return grey("plan", `plan failed: ${p.error.message || p.error}`);
  const r = p.value && typeof p.value === "object" ? p.value : {};
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : "";
  if (name) return pass("plan", name);
  // Never guess a plan: no name is grey, with the probe's reason when it gave one.
  return grey("plan", r.why ? `unknown — ${r.why}` : "unknown");
}

function checkModels(probes, agent) {
  const p = probe(probes, "models", agent.id);
  if (p.missing) return grey("models", "models probe not provided");
  if (p.error) return grey("models", `models failed: ${p.error.message || p.error}`);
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
  if (p.error) return grey("sandbox ready", `sandbox failed: ${p.error.message || p.error}`);
  const r = p.value && typeof p.value === "object" ? p.value : {};
  if (r.ready === true) return pass("sandbox ready", r.why || "ready");
  if (r.ready === false) return fail("sandbox ready", r.why || "not ready", sandboxFix(r.why));
  return grey("sandbox ready", r.why || "unknown");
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
    }
    lines.push("");
  }
  return redact(lines.join("\n"));
}
