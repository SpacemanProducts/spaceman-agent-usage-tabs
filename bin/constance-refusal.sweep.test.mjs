// Sweep wiring for bin/constance-refusal.mjs: a job that finishes without a
// done file gets its log tail judged by detectRefusal() (refusalFail in
// constance.mjs). A hit marks the job "refused" with the wall's kind/reason/
// until on the job, pauses the agent in agent-pauses.json, and frees the
// job's files (refused is not a reserved status, never in reviewQueue). A
// done file or a clean log is never a refusal. End to end in a scratch state
// dir: seed jobs.json with dead pids and log files, run `constance jobs`
// (its sweep), read jobs.json and agent-pauses.json back.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { conflicts, reviewQueue } from "./constance-jobs.mjs";
import { secondTry } from "./constance-retry.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
// Everything lives under one scratch root; fake HOME and XDG_STATE_HOME point
// into it so the CLI's state dir is <root>/state/omarchy/agent-usage-tabs.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-refusal-sweep-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-refusal-sweep-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const fakeHome = path.join(root, "home"), state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");   // openStore's dir: jobs.json lives here
const proj = path.join(root, "proj");            // the "project folder" the jobs ran in
const tmp = path.join(root, "tmp");
const logs = path.join(root, "logs");
for (const d of [fakeHome, tabs, storeDir, proj, tmp, logs, path.join(proj, ".constance")]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(fakeHome, ".local", "bin"), { recursive: true });
fs.mkdirSync(path.join(fakeHome, "Projects"), { recursive: true });
fs.writeFileSync(path.join(proj, "a.txt"), "a\n");
// Fresh collector data and empty settings: nothing launches, nothing collects.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({}));
// A fake /proc for copiesView's readMachine (same shape as constance-donefile.test.mjs).
const proc = path.join(root, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

// Three jobs, all running with a dead pid. Job 1 exits with no done file and a
// paywall in its log -> refused. Job 2 exits clean with no scary words ->
// finished as usual. Job 3 writes a done file even though its log says
// "Upgrade to Pro" -> finished, the done file always wins.
const deadPid = spawnSync("true").pid || 999999;
const writeLog = (name, text) => { const f = path.join(logs, name); fs.writeFileSync(f, text); return f; };
const base = { status: "running", dir: proj, files: [], task: "refusal check", startedAt: Date.now() - 60e3, pid: deadPid };
const jobs = [
  { ...base, id: 1, agent: "devin", files: ["bin/only-refused.mjs"], log: writeLog("devin-wall.log", "Working on it.\nError: Upgrade to Pro to continue using this model.\n") },
  { ...base, id: 2, agent: "grok", log: writeLog("grok-clean.log", "Working on the task.\nMade the edits.\nAll done, nothing else to report.\n") },
  { ...base, id: 3, agent: "copilot", log: writeLog("copilot-done.log", "Upgrade to Pro was mentioned in the diff comment.\nDone.\n") },
];
fs.writeFileSync(path.join(proj, ".constance", "done-3.json"), JSON.stringify({ summary: "all done", files: [] }) + "\n");
fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal: null, jobs, next: 4, guards: {} }, null, 2) + "\n");

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });

try {
  const r = run("jobs"); // jobsCmd() runs sweep() first
  assert.equal(r.status, 0, `constance jobs failed: ${r.stderr}`);

  const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
  const byId = (id) => after.find((j) => j.id === id);
  for (const id of [1, 2, 3]) assert.ok(byId(id), `job ${id} still in jobs.json`);

  // The paywall run: refused, with the wall's details kept on the job.
  const j1 = byId(1);
  assert.equal(j1.status, "refused");
  assert.equal(j1.doneSource, "exit");
  assert.equal(j1.refusal?.kind, "refusal");
  assert.match(j1.refusal?.reason || "", /plan upgrade/);
  assert.ok(j1.refusal && "until" in j1.refusal, "refusal.until is stored even when null");

  // Its files are free for a new job: refused is not a reserved status.
  assert.equal(conflicts(after, proj, ["bin/only-refused.mjs"]).length, 0, "a refused job's files no longer conflict");

  // Never reviewed: not in the review queue, and refused jobs don't count in
  // the second-try chain (only "sent back" jobs do).
  assert.deepEqual(reviewQueue(after).map((j) => j.id).sort(), [2, 3], "reviewQueue holds only the finished jobs");
  assert.equal(secondTry([{ id: 8, status: "refused", files: ["x.js"] }, { id: 9, status: "refused", files: ["x.js"] }], { files: ["x.js"] }), null,
    "two refused jobs on the same files are not a second-try chain");

  // The agent is paused in her state dir until the wall lifts (30 min default).
  const pauses = JSON.parse(fs.readFileSync(path.join(storeDir, "agent-pauses.json"), "utf8"));
  assert.ok(pauses.devin, "devin has a pause entry");
  assert.equal(pauses.devin.reason, j1.refusal.reason);
  assert.ok(Number.isFinite(pauses.devin.until) && pauses.devin.until > Date.now(), "pause has a future until");
  assert.ok(!pauses.grok && !pauses.copilot, "only the refused job's agent is paused");

  // A clean exit-finished job is unchanged.
  const j2 = byId(2);
  assert.equal(j2.status, "finished");
  assert.equal(j2.doneSource, "exit");
  assert.equal(j2.refusal, undefined, "no refusal on a clean run");

  // A done file means the agent finished its own way: scary words don't count.
  const j3 = byId(3);
  assert.equal(j3.status, "finished");
  assert.equal(j3.doneSource, "done-file");
  assert.equal(j3.refusal, undefined, "a done file is never a refusal");

  console.log("constance-refusal.sweep: ok");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
