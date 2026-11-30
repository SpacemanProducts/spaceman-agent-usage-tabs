import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEntry, readSettings, settingsFile } from "./constance-levels-cli.mjs";

const now = Date.UTC(2026, 10, 29, 12);
const H = 3600e3;

// Fake home, state dir and project folder in the temp dir: nothing here may
// touch the real home. HOME is pointed at the fake dir so os.homedir() — used
// by validateEntry when no opts are passed — agrees with it.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-levels-cli-home-"));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "constance-levels-cli-state-"));
const project = fs.mkdtempSync(path.join(os.tmpdir(), "constance-levels-cli-proj-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "constance-levels-cli.mjs");
const settingsPath = path.join(state, "omarchy", "agent-usage-tabs", "settings.json");
const run = (...args) =>
  spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, HOME: home, XDG_STATE_HOME: state },
    encoding: "utf8",
  });
const readFile = () => JSON.parse(fs.readFileSync(settingsPath, "utf8"));

// ---- settingsFile: same XDG/HOME base as every other module ----
assert.equal(
  settingsFile({ XDG_STATE_HOME: state }),
  path.join(state, "omarchy", "agent-usage-tabs", "settings.json")
);
assert.equal(
  settingsFile({ HOME: home }),
  path.join(home, ".local", "state", "omarchy", "agent-usage-tabs", "settings.json"),
  "no XDG_STATE_HOME falls back to ~/.local/state"
);

// ---- readSettings: anything unusable is {} ----
assert.deepEqual(readSettings(path.join(home, "does-not-exist.json")), {});
const malformed = path.join(home, "malformed.json");
fs.writeFileSync(malformed, "this is not json{{{");
assert.deepEqual(readSettings(malformed), {}, "malformed JSON reads as {}");
fs.writeFileSync(malformed, "[1, 2, 3]");
assert.deepEqual(readSettings(malformed), {}, "a JSON array reads as {}");
fs.writeFileSync(malformed, JSON.stringify({ keep: 1 }));
assert.deepEqual(readSettings(malformed), { keep: 1 });

// ---- buildEntry: strict ----
let r = buildEntry({ agent: " devin ", project: "*", level: "strict" }, now);
assert.equal(r.entry.agent, "devin", "agent is trimmed");
assert.equal(r.entry.project, "*", "project is trimmed");
assert.equal(r.entry.level, "strict");
assert.equal(r.entry.setAt, now);
assert.equal(r.entry.expiresAt, undefined);
assert.deepEqual(r.problems, []);
assert.equal(r.rejected, null);

// ---- buildEntry: extended ----
r = buildEntry({ agent: "devin", project: "*", level: "extended", reads: ["/opt/x", "/srv/data"] }, now);
assert.equal(r.entry.level, "extended");
assert.deepEqual(r.entry.extraRead, ["/opt/x", "/srv/data"], "reads become extraRead");
assert.equal(r.rejected, null);
r = buildEntry({ agent: "devin", project: "*", level: "extended" }, now);
assert.equal(r.entry.level, "extended");
assert.equal(r.entry.extraRead, undefined, "no reads means no extraRead key");

// ---- buildEntry: host ----
r = buildEntry({ agent: "devin", project, level: "host", hours: "2" }, now);
assert.equal(r.entry.level, "host");
assert.equal(r.entry.expiresAt, now + 2 * H, "expiresAt is setAt + hours");
assert.deepEqual(r.problems, []);
assert.equal(r.rejected, null);
r = buildEntry({ agent: "devin", project, level: "host", hours: 0.5 }, now);
assert.equal(r.entry.expiresAt, now + 0.5 * H, "fractional hours work");

// A host entry that fails validation is demoted to strict and the rejected
// entry is reported back.
for (const [args, why] of [
  [{ agent: "devin", project, level: "host" }, "no --hours means no expiresAt"],
  [{ agent: "devin", project, level: "host", hours: "abc" }, "non-numeric --hours"],
  [{ agent: "devin", project, level: "host", hours: 25 }, "over 24 h"],
  [{ agent: "devin", project, level: "host", hours: -1 }, "negative --hours"],
  [{ agent: "devin", project: "*", level: "host", hours: 2 }, "host can't be global"],
  [{ agent: "*", project, level: "host", hours: 2 }, "host can't be anonymous"],
  [{ agent: "devin", project: "relative/dir", level: "host", hours: 2 }, "host folder must be absolute"],
  [{ agent: "devin", project: home, level: "host", hours: 2 }, "host can't cover home"],
]) {
  const got = buildEntry(args, now);
  assert.equal(got.entry.level, "strict", `${why}: written level is strict`);
  assert.equal(got.entry.agent, args.agent);
  assert.equal(got.rejected?.level, "host", `${why}: rejected entry keeps the request`);
  assert.ok(got.problems.length > 0, `${why}: a problem is reported`);
}
// A bad --hours on a non-host level is only a note: the entry itself stays.
r = buildEntry({ agent: "devin", project: "*", level: "extended", hours: "lots" }, now);
assert.equal(r.entry.level, "extended");
assert.equal(r.entry.expiresAt, undefined);
assert.ok(r.problems.some((p) => /--hours must be a positive number/.test(p)));
assert.equal(r.rejected, null);

// ---- buildEntry: unknown level and unsafe reads demote to strict ----
r = buildEntry({ agent: "devin", project: "*", level: "bogus" }, now);
assert.equal(r.entry.level, "strict");
assert.ok(r.problems.some((p) => /unknown level/.test(p)));
assert.equal(r.rejected, null, "strict is a valid entry, nothing rejected");
for (const bad of ["relative/path", home, path.join(home, "sub"), "/"]) {
  const got = buildEntry({ agent: "devin", project: "*", level: "extended", reads: [bad] }, now);
  assert.equal(got.entry.level, "strict", `extraRead ${bad} demotes to strict`);
  assert.equal(got.rejected?.level, "extended");
}
// An extraRead overlapping the project folder is refused too.
r = buildEntry({ agent: "devin", project, level: "extended", reads: [path.join(project, "sub")] }, now);
assert.equal(r.entry.level, "strict");

// ---- writeSettings via the CLI: atomic write under the lock, other keys kept ----
fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
fs.writeFileSync(
  settingsPath,
  JSON.stringify({
    someOtherSetting: 42,
    constanceSandboxLevels: [{ agent: "grok", project: "*", level: "strict", setAt: now - 1 }],
  }) + "\n"
);
let res = run("set", "devin", project, "extended", "--read", "/opt/x");
assert.equal(res.status, 0, res.stderr);
assert.match(res.stdout, /wrote /);
let saved = readFile();
assert.equal(saved.someOtherSetting, 42, "unrelated settings keys are kept");
assert.equal(saved.constanceSandboxLevels.length, 2);
const added = saved.constanceSandboxLevels.find((e) => e.agent === "devin");
assert.equal(added.level, "extended");
assert.deepEqual(added.extraRead, ["/opt/x"]);
assert.ok(saved.constanceSandboxLevels.some((e) => e.agent === "grok"), "other entries kept");
assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600, "settings.json is written 0600");
assert.ok(!fs.existsSync(`${settingsPath}.lock`), "the lock is released after set");
assert.deepEqual(
  fs.readdirSync(path.dirname(settingsPath)).filter((n) => n.endsWith(".tmp")),
  [],
  "the tmp file is renamed away, never left behind"
);
// The set is logged to the Constance log under the same fake state dir.
const logFile = path.join(state, "omarchy", "agent-usage-tabs", "constance", "log.jsonl");
assert.ok(fs.existsSync(logFile), "set appends to the Constance log");
assert.match(fs.readFileSync(logFile, "utf8"), /Sandbox level set: devin/);

// Setting the same agent+project again replaces, not appends.
res = run("set", "devin", project, "strict");
assert.equal(res.status, 0, res.stderr);
saved = readFile();
assert.equal(saved.constanceSandboxLevels.length, 2, "same agent+project replaces its entry");
const replaced = saved.constanceSandboxLevels.find((e) => e.agent === "devin");
assert.equal(replaced.level, "strict");
assert.equal(replaced.extraRead, undefined);

// A malformed settings.json is treated as empty: the write still succeeds and
// produces a valid file containing only the new entry.
fs.writeFileSync(settingsPath, "{not json at all");
res = run("set", "grok", "*", "strict");
assert.equal(res.status, 0, res.stderr);
saved = readFile();
assert.deepEqual(
  saved.constanceSandboxLevels.map((e) => `${e.agent}:${e.level}`),
  ["grok:strict"],
  "malformed settings lose their old list, the new entry is written"
);

// A stale lock (dead pid) is taken over; the set still lands.
const gone = spawnSync(process.execPath, ["-e", ""]);
fs.writeFileSync(`${settingsPath}.lock`, String(gone.pid));
res = run("set", "devin", project, "strict");
assert.equal(res.status, 0, `stale lock is broken: ${res.stderr}`);
assert.ok(!fs.existsSync(`${settingsPath}.lock`), "stale lock is removed");
assert.ok(readFile().constanceSandboxLevels.some((e) => e.agent === "devin"));

// A live lock is honored: the writer waits, then fails instead of clobbering.
const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
try {
  fs.writeFileSync(`${settingsPath}.lock`, String(holder.pid));
  const t0 = Date.now();
  res = run("set", "codex", "*", "strict");
  assert.equal(res.status, 1, "a held lock fails the set");
  assert.match(res.stderr, /locked by another writer/);
  assert.ok(Date.now() - t0 >= 4000, "it waited for the lock before giving up");
  assert.ok(!readFile().constanceSandboxLevels.some((e) => e.agent === "codex"), "nothing was written");
} finally {
  holder.kill();
  try { fs.unlinkSync(`${settingsPath}.lock`); } catch {}
}

for (const d of [home, state, project]) fs.rmSync(d, { recursive: true, force: true });
console.log("constance-levels-cli: tests passed");
