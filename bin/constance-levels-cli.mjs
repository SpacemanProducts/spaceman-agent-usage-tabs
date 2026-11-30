#!/usr/bin/env node
// Constance sandbox levels CLI: the owner's one way to relax a worker's
// sandbox, per agent and per project. It reads and writes the same
// `constanceSandboxLevels` list in settings.json that bin/constance-levels.mjs
// defines, and every rule (host = one agent + one folder, <= 24 h, no "*",
// which extraRead paths are safe) is checked by that module's own
// validateEntry/describe — this file never re-implements them.
//
//   node bin/constance-levels-cli.mjs set <agent> <project> strict|extended|host
//        [--read PATH ...] [--hours N]
//   node bin/constance-levels-cli.mjs show [agent project]
//
// `set` replaces any existing entry for the same agent+project pair, prints
// describe() for the level it actually wrote, and appends one line to the
// Constance log. Anything invalid — an unknown level, a bad --read path, a
// host without a usable --hours — falls back to strict, which is also the
// default when nothing is set.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LEVELS, MAX_HOST_MS, validateEntry, describe, resolveLevel } from "./constance-levels.mjs";
import { stateDir, openStore } from "./constance-jobs.mjs";

// The plugin's settings.json sits next to the constance state dir, under the
// same XDG_STATE_HOME (or HOME/.local/state) base every other module uses.
export function settingsFile(env = process.env) {
  const base = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state");
  return path.join(base, "omarchy", "agent-usage-tabs", "settings.json");
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

// Honor the same `${settings}.lock` file settings-set.mjs uses, so the two
// CLIs never read-modify-write settings.json at the same time. A lock whose
// recorded pid is dead is stale and taken over.
function acquireLock(lock) {
  const until = Date.now() + 5000;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx", 0o600);
      try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let holder = 0, mtime = 0;
      try { holder = Number(fs.readFileSync(lock, "utf8").trim()) || 0; } catch { holder = -1; }
      try { mtime = fs.statSync(lock).mtimeMs; } catch { mtime = 0; }
      const held = holder > 0 ? pidAlive(holder) : holder === -1 && Date.now() - mtime <= 2000;
      if (held) {
        if (Date.now() > until) throw new Error("settings.json is locked by another writer");
        sleepSync(10);
        continue;
      }
      try { fs.unlinkSync(lock); } catch {}
    }
  }
}

function releaseLock(lock) {
  let holder = 0;
  try { holder = Number(fs.readFileSync(lock, "utf8").trim()) || 0; } catch { return; }
  if (holder === process.pid) { try { fs.unlinkSync(lock); } catch {} }
}

export function readSettings(file = settingsFile()) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")); return d && typeof d === "object" && !Array.isArray(d) ? d : {}; }
  catch { return {}; }
}

function writeSettings(settings, file = settingsFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  acquireLock(lock);
  try {
    // Re-read inside the lock so a settings-set that landed while we parsed
    // our argv isn't clobbered.
    const current = readSettings(file);
    const list = Array.isArray(current.constanceSandboxLevels) ? current.constanceSandboxLevels : [];
    const next = { ...current, constanceSandboxLevels: [...list.filter((e) => !(e && e.agent === settings.agent && e.project === settings.project)), settings.entry] };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
    return next.constanceSandboxLevels;
  } finally { releaseLock(lock); }
}

// argv -> the entry to store, plus the problems found. The level defaults to
// strict and any problem demotes the entry to strict (keeping agent/project),
// so a typo can never weaken a sandbox by accident.
export function buildEntry(args, now = Date.now()) {
  const { agent = "", project = "", level = "strict", reads = [], hours } = args;
  const entry = { agent: String(agent).trim(), project: String(project).trim(), level: LEVELS.includes(level) ? level : "strict", setAt: now };
  const problems = [];
  if (!LEVELS.includes(level)) problems.push(`unknown level ${JSON.stringify(level)} — using strict`);
  if (entry.level === "extended" && reads.length) entry.extraRead = reads;
  const h = Number(hours);
  if (hours !== undefined && hours !== "") {
    if (!Number.isFinite(h) || h <= 0) problems.push(`--hours must be a positive number of hours: ${hours}`);
    else entry.expiresAt = now + h * 3600e3;
  }
  const errors = validateEntry(entry, now);
  if (errors.length) {
    problems.push(...errors);
    return { entry: { agent: entry.agent, project: entry.project, level: "strict", setAt: now }, problems, rejected: entry };
  }
  return { entry, problems, rejected: null };
}

function parseSet(argv) {
  const pos = [], reads = [];
  let hours;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--read") { if (argv[i + 1] === undefined) throw new Error("--read needs a path"); reads.push(argv[++i]); }
    else if (argv[i] === "--hours") { if (argv[i + 1] === undefined) throw new Error("--hours needs a number"); hours = argv[++i]; }
    else if (argv[i].startsWith("--")) throw new Error(`unknown option: ${argv[i]}`);
    else pos.push(argv[i]);
  }
  if (pos.length !== 3) throw new Error("usage: set <agent> <project> strict|extended|host [--read PATH ...] [--hours N]");
  return { agent: pos[0], project: pos[1], level: pos[2], reads, hours };
}

function printDescribe(entry) {
  const d = describe(entry);
  for (const e of d.exposes) console.log(`  exposes: ${e}`);
  for (const p of d.brokenPromises) console.log(`  can no longer promise: ${p}`);
  if (!d.exposes.length && !d.brokenPromises.length) console.log("  strict sandbox: nothing extra exposed, every promise kept");
}

function cmdSet(argv) {
  const args = parseSet(argv);
  const { entry, problems, rejected } = buildEntry(args);
  for (const p of problems) console.log(`note: ${p}`);
  if (rejected) {
    const why = validateEntry(rejected).join("; ");
    console.log(`note: requested ${rejected.level} for ${rejected.agent} in ${rejected.project} is not allowed (${why}); wrote strict instead`);
  }
  const file = settingsFile();
  writeSettings({ agent: entry.agent, project: entry.project, entry }, file);
  printDescribe(entry);
  if (entry.expiresAt) console.log(`  expires: ${new Date(entry.expiresAt).toISOString()}`);
  const text = `Sandbox level set: ${entry.agent} in ${entry.project} -> ${entry.level}` +
    (entry.extraRead?.length ? ` (read-only: ${entry.extraRead.join(", ")})` : "") +
    (entry.expiresAt ? ` until ${new Date(entry.expiresAt).toISOString()}` : "");
  openStore(stateDir()).log({ kind: "note", text });
  console.log(`wrote ${file}`);
  console.log(text);
}

function cmdShow(argv) {
  const settings = readSettings();
  const list = Array.isArray(settings.constanceSandboxLevels) ? settings.constanceSandboxLevels : [];
  if (argv.length === 2) {
    const r = resolveLevel(settings, argv[0], argv[1]);
    console.log(`level for ${argv[0]} in ${argv[1]}: ${r.level}`);
    console.log(`  ${r.why}`);
    if (r.extraRead.length) console.log(`  read-only: ${r.extraRead.join(", ")}`);
    if (r.expiresAt) console.log(`  expires: ${new Date(r.expiresAt).toISOString()}`);
    printDescribe(r);
    return;
  }
  if (argv.length) throw new Error("usage: show [agent project]");
  if (!list.length) { console.log("no sandbox levels set — every agent runs strict"); return; }
  for (const e of list) {
    const d = describe(e);
    console.log(`${e?.agent ?? "?"} in ${e?.project ?? "?"}: ${LEVELS.includes(e?.level) ? e.level : "strict"}` +
      (e?.expiresAt ? ` until ${new Date(e.expiresAt).toISOString()}` : ""));
    if (Array.isArray(e?.extraRead) && e.extraRead.length) console.log(`  read-only: ${e.extraRead.join(", ")}`);
    for (const x of d.exposes) console.log(`  exposes: ${x}`);
    for (const p of d.brokenPromises) console.log(`  can no longer promise: ${p}`);
  }
}

const USAGE = "usage: constance-levels-cli.mjs set <agent> <project> strict|extended|host [--read PATH ...] [--hours N] | show [agent project]";

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === "set") cmdSet(rest);
    else if (cmd === "show" || cmd === undefined) cmdShow(rest);
    else throw new Error(`unknown command: ${cmd}\n${USAGE}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
