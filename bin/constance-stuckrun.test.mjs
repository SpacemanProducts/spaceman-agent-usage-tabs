// constance-stuckrun.mjs wiring (split out of constance.mjs): the module loads,
// bindStuckRunDeps accepts a fake sweep, checkStuck tolerates empty and
// malformed job stores without notifying anyone, notifies once for a genuinely
// stuck job, and takeoverCmd fails cleanly on an unknown job id. Everything runs
// against a mktemp fake HOME + XDG_STATE_HOME with a fake notify-send on PATH;
// no real agent is ever launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then /run,
// then ~/.cache, then os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-stuckrun-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-stuckrun-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

// Fake notify-send first on PATH: records every call, never shows anything.
const bindir = path.join(root, "bin");
fs.mkdirSync(bindir, { recursive: true });
const notifyLog = path.join(root, "notify.log");
fs.writeFileSync(path.join(bindir, "notify-send"), `#!/bin/sh\necho "$@" >> "${notifyLog}"\n`, { mode: 0o755 });
process.env.PATH = `${bindir}${path.delimiter}${process.env.PATH || ""}`;

const M = await import("./constance-stuckrun.mjs");
const { store } = await import("./constance-ctx.mjs");
const { activitySignature } = await import("./constance-stuck.mjs");

// ---- module loads and exports the wiring
assert.equal(typeof M.checkStuck, "function");
assert.equal(typeof M.takeOver, "function");
assert.equal(typeof M.takeoverCmd, "function");
assert.equal(typeof M.bindStuckRunDeps, "function");

// ---- bindStuckRunDeps accepts a fake sweep
let swept = 0;
assert.doesNotThrow(() => M.bindStuckRunDeps({ sweep() { swept++; } }));

// ---- checkStuck on an empty job store: no throw, nobody notified
assert.doesNotThrow(() => M.checkStuck());
assert.equal(fs.existsSync(notifyLog), false, "empty store must not notify");

// ---- malformed jobs.json: junk goal/jobs entries are cleaned, still quiet
fs.writeFileSync(store.file, JSON.stringify({ goal: 5, jobs: [null, "x", 42, { id: "bad" }], next: "z" }));
assert.doesNotThrow(() => M.checkStuck());
assert.equal(store.read().goal, null, "non-object goal reads as null");
assert.equal(store.read().jobs.length, 1, "non-object jobs dropped, object kept");
assert.equal(fs.existsSync(notifyLog), false, "malformed store must not notify");
fs.writeFileSync(store.file, "{not json");
assert.doesNotThrow(() => M.checkStuck());
assert.equal(fs.existsSync(notifyLog), false, "unparseable store must not notify");

// ---- a genuinely stuck running job is logged and notified exactly once
const jobDir = fs.mkdtempSync(path.join(root, "jobdir-"));
const jobLog = path.join(root, "job-1.log");
fs.writeFileSync(jobLog, "");
const old = Date.now() - 20 * 60e3;
const sig = activitySignature(jobDir, jobLog);
store.update((s) => {
  s.jobs = [{ id: 1, agent: "grok", status: "running", startedAt: old, dir: jobDir, files: [], prompt: "do x", log: jobLog,
    activity: { sig, at: old, checkedAt: Date.now() - 60e3 } }];
  return s;
});
assert.doesNotThrow(() => M.checkStuck());
const calls = fs.existsSync(notifyLog) ? fs.readFileSync(notifyLog, "utf8").trim().split("\n") : [];
assert.equal(calls.length, 1, "one notification for the newly stuck job");
assert.match(calls[0], /Job 1 looks stuck/);
assert.match(calls[0], /quiet for 20 min; process gone and no done file/);
const kinds = store.readLog().map((e) => e.kind);
assert.ok(kinds.includes("stuck"), "stuck event logged");
assert.doesNotThrow(() => M.checkStuck());
assert.equal(fs.readFileSync(notifyLog, "utf8").trim().split("\n").length, 1, "no repeat notification");

// ---- takeoverCmd on an unknown job id fails cleanly (exit 1, stderr reason, sweep ran)
const child = path.join(root, "child.mjs");
fs.writeFileSync(child, [
  `import fs from "node:fs";`,
  `import { bindStuckRunDeps, takeoverCmd } from ${JSON.stringify(new URL("./constance-stuckrun.mjs", import.meta.url).href)};`,
  `bindStuckRunDeps({ sweep() { fs.appendFileSync(${JSON.stringify(path.join(root, "swept.marker"))}, "swept\\n"); } });`,
  `takeoverCmd();`,
].join("\n"));
const r = spawnSync(process.execPath, [child, "takeover", "999"], { env: process.env, encoding: "utf8", timeout: 30000 });
assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stderr}`);
assert.match(r.stderr, /No goal is running\./);
assert.equal(fs.existsSync(path.join(root, "swept.marker")), true, "bound sweep ran before the refusal");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-stuckrun: ok");
