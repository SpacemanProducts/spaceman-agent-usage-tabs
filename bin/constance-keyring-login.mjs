// constance-keyring-login.mjs — hand ONE agent's login to its sandbox without
// the desktop keyring or its D-Bus session. The sandbox (constance-sandbox.mjs)
// keeps the keyring closed, so an agent whose login lives there can't sign in.
// This module reads that one secret on the HOST (never inside the sandbox) and
// either returns it in an environment variable or writes it to a 0600 file in
// the job's temp folder for the sandbox to bind in. This file only prepares
// the login.
//
// Off by default. settings.json `constanceKeyringLogin` is an object like
// {copilot:true, cursor:false, antigravity:false}; only agents set to true are
// handled. Missing settings, or an agent absent from the object, means off.
//
// The AGENTS table comes from research job 1374, which read the agents'
// docs/binary/collector sources — not a live keyring check — so every entry
// keeps verified:false and a note saying what is still unverified. An entry
// with `deliver: null` means the login cannot be taken this way;
// prepareLogin returns a clear reason for it and never fakes a value.
//
// The secret is never logged, printed, stored in jobs.json, or thrown. Errors
// carry only the agent id and the lookup attribute names. cleanup() overwrites
// then unlinks any file it created and is safe to call twice.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Per agent: how to read its login from the keyring and how to hand it over.
//   lookup: [attribute pairs] for `secret-tool lookup <key> <value> ...`
//   deliver: 'env' (return in env[envName]) | 'file' (write jobTmp/fileName) |
//            null (cannot take a login this way — clear reason, never a fake)
//   envName / fileName: the env var / file name for that delivery
//   dest: where the sandbox binds a 'file' delivery read-only inside the box
//         ($HOME is expanded there); absent means the job-tmp path itself
//   note: what is still unverified, or why delivery is impossible
//   verified: false — research job 1374 read docs/binary/collector, not a live
//   keyring, so no entry is confirmed against a real secret-tool lookup yet
export const AGENTS = {
  copilot: {
    lookup: [["service", "copilot-cli"]],
    deliver: "env",
    envName: "COPILOT_GITHUB_TOKEN",
    note: "research 1374 (docs/binary/collector, not a live check): service 'copilot-cli', handed over as COPILOT_GITHUB_TOKEN",
    verified: false,
  },
  cursor: {
    lookup: [["service", "cursor-credentials"], ["account", "cursor-user"]],
    deliver: "env",
    envName: "CURSOR_AUTH_TOKEN",
    note: "research 1374 (docs/binary/collector, not a live check): service 'cursor-credentials' + account 'cursor-user'; domain prefix unverified",
    verified: false,
  },
  antigravity: {
    lookup: [["service", "gemini"], ["username", "antigravity"]],
    deliver: "file",
    fileName: "antigravity-oauth-token",
    dest: "$HOME/.gemini/antigravity-cli/antigravity-oauth-token",
    note: "research 1374 (docs/binary/collector, not a live check): the CLI reads ~/.gemini/antigravity-cli/antigravity-oauth-token",
    verified: false,
  },
};

const NOOP = () => {};
const has = (obj, key) => Object.hasOwn(obj, key);

// The attribute names only — safe to put in an error message (never the value).
const attrNames = (lookup) => lookup.map(([k]) => String(k)).join(", ");

// Default host lookup: run `secret-tool lookup <k> <v> ...` and return stdout.
// Only the lookup attribute names/values go on argv — the secret itself is
// never an argument; it comes back on stdout. Injected through deps.run so
// tests use a fake and never touch the real keyring.
export const defaultRun = (attrs, timeout = 60000) =>
  execFileSync("secret-tool", ["lookup", ...attrs], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout,
  });
// The availability probe runs on every status read, so it gives up quickly
// (a locked keyring waits on an unlock prompt).
const PROBE_TIMEOUT_MS = 3000;

// secret-tool prints the secret followed by a newline; drop one trailing newline.
const cleanSecret = (out) => String(out ?? "").replace(/\r?\n$/, "");

// Replace every occurrence of `secret` in `text` with [redacted]. An empty or
// missing secret leaves the text unchanged (there is nothing to hide).
export function redact(text, secret) {
  const s = String(text ?? "");
  if (secret == null || secret === "") return s;
  return s.split(String(secret)).join("[redacted]");
}

// jobTmp must be an existing directory owned by the current user; "" when it is
// usable, else a short reason. Used only for file delivery.
function jobTmpProblem(jobTmp) {
  if (typeof jobTmp !== "string" || jobTmp === "") return "no job temp folder";
  let st;
  try { st = fs.statSync(jobTmp); } catch { return "job temp folder does not exist"; }
  if (!st.isDirectory()) return "job temp folder is not a directory";
  const uid = typeof process.getuid === "function" ? process.getuid() : st.uid;
  if (st.uid !== uid) return "job temp folder is not owned by the current user";
  return "";
}

// Probe only: would this agent's keyring lookup return a secret? Runs the
// same lookup prepareLogin uses (deps.run overrides it; default is real
// secret-tool) and returns a boolean — the secret itself is discarded inside
// this function and is never returned, logged or thrown, so callers like
// judgeAll can check readability without ever holding the value. Agents with
// no lookup or no delivery (deliver == null) can't receive a per-job login,
// so they read as not readable.
export function loginReadable(agent, deps = {}) {
  const entry = typeof agent === "string" ? AGENTS[agent] : null;
  if (!entry || entry.deliver == null || !Array.isArray(entry.lookup) || entry.lookup.length === 0) return false;
  const run = typeof deps.run === "function" ? deps.run : (x) => defaultRun(x, PROBE_TIMEOUT_MS);
  const attrs = entry.lookup.flatMap(([k, v]) => [String(k), String(v)]);
  try {
    return cleanSecret(run(attrs)) !== "";
  } catch {
    return false;
  }
}

// Prepare one agent's keyring login for the sandbox.
//   prepareLogin({ agent, settings, jobTmp, deps }) ->
//     { ok, env, files, dest, cleanup, reason }
// deps.run(attrs) overrides the host lookup (default: real secret-tool).
export function prepareLogin({ agent, settings, jobTmp, deps = {} } = {}) {
  const fail = (reason) => ({ ok: false, env: {}, files: [], dest: null, cleanup: NOOP, reason });

  if (typeof agent !== "string" || !has(AGENTS, agent))
    return fail(`unknown keyring-login agent: ${JSON.stringify(agent)}`);

  const entry = AGENTS[agent];
  const login = settings && typeof settings === "object" ? settings.constanceKeyringLogin : null;
  if (!login || typeof login !== "object" || login[agent] !== true)
    return fail(`keyring login is off for ${agent} (set constanceKeyringLogin.${agent} to true in settings.json)`);

  if (entry.deliver === null)
    return fail(`cannot take a ${agent} login this way: ${entry.note || "no delivery method"}`);

  const run = typeof deps.run === "function" ? deps.run : defaultRun;
  const attrs = entry.lookup.flatMap(([k, v]) => [String(k), String(v)]);

  let value;
  try {
    value = cleanSecret(run(attrs));
  } catch {
    // Never surface the raw error or the secret: only the agent and attr names.
    return fail(`keyring lookup failed for ${agent} (attributes: ${attrNames(entry.lookup)})`);
  }
  if (value === "") return fail(`keyring lookup returned no secret for ${agent} (attributes: ${attrNames(entry.lookup)})`);

  if (entry.deliver === "env") {
    if (!entry.envName) return fail(`no env var name configured for ${agent}`);
    return { ok: true, env: { [entry.envName]: value }, files: [], dest: null, cleanup: NOOP, reason: "" };
  }

  // deliver === "file"
  if (!entry.fileName) return fail(`no file name configured for ${agent}`);
  const bad = jobTmpProblem(jobTmp);
  if (bad) return fail(`${bad}: cannot write ${agent} login file`);

  const filePath = path.join(jobTmp, entry.fileName);
  let fd;
  try {
    // 'wx' fails if the file already exists — never clobber a prior login.
    fd = fs.openSync(filePath, "wx", 0o600);
    fs.writeSync(fd, value);
  } catch {
    if (fd != null) {
      try { fs.closeSync(fd); } catch {}
      // openSync succeeded but the write failed: remove the half-written file.
      try { fs.unlinkSync(filePath); } catch {}
    }
    return fail(`could not write ${agent} login file (attributes: ${attrNames(entry.lookup)})`);
  }
  fs.closeSync(fd);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    // Overwrite the bytes, then unlink. Best effort; safe to call twice.
    try {
      const wfd = fs.openSync(filePath, "r+");
      try { fs.writeSync(wfd, Buffer.alloc(Buffer.byteLength(value) || 1)); } finally { fs.closeSync(wfd); }
    } catch {}
    try { fs.unlinkSync(filePath); } catch {}
  };

  return { ok: true, env: {}, files: [filePath], dest: entry.dest ?? null, cleanup, reason: "" };
}