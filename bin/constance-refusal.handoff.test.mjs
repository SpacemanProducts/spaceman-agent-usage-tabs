// Handoff wiring for bin/constance-refusal.mjs: when refusalFail(j) in
// constance.mjs marks a job refused and pauses its agent, the job's work goes
// back on the ready queue (queue.json in her state dir) exactly once, agent-
// less — judge() already skips the paused agent. End to end in a scratch
// state dir like constance-refusal.sweep.test.mjs: seed jobs.json with a dead
// pid and a paywall log, run `constance jobs` (its sweep), read queue.json
// back through pendingTasks().
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pendingTasks } from "./constance-queue.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
// Everything lives under one scratch root; fake HOME and XDG_STATE_HOME point
// into it so the CLI's state dir is <root>/state/omarchy/agent-usage-tabs.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-refusal-handoff-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-refusal-handoff-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const fakeHome = path.join(root, "home"), state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");   // openStore's dir: jobs.json and queue.json live here
const proj = path.join(root, "proj");            // the "project folder" the job ran in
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

// One running job with a dead pid: no done file, a paywall in its log ->
// refused. It carries the task/files/items/title a real handOut would store.
const deadPid = spawnSync("true").pid || 999999;
const jobLog = path.join(logs, "devin-wall.log");
fs.writeFileSync(jobLog, "Working on it.\nError: Upgrade to Pro to continue using this model.\n");
const job = {
  id: 1, goal: "g1", agent: "devin", account: null, repo: proj, dir: proj,
  files: ["bin/widget.mjs", "bin/widget.test.mjs"], task: "fix the widget", title: "Widget fix", items: [2],
  status: "running", createdAt: Date.now() - 60e3, startedAt: Date.now() - 60e3, pid: deadPid, log: jobLog,
};
fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal: null, jobs: [job], next: 2, guards: {} }, null, 2) + "\n");

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });

try {
  const r = run("jobs"); // jobsCmd() runs sweep() first
  assert.equal(r.status, 0, `constance jobs failed: ${r.stderr}`);

  const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
  const j1 = after.find((j) => j.id === 1);
  assert.equal(j1.status, "refused");
  assert.equal(j1.requeued, true, "the refused job is marked requeued");

  // The work is back on the ready queue exactly once: same task, files,
  // items and title, tagged with the job's goal, and no agent pin.
  const pending = pendingTasks(proj, storeDir, "g1");
  assert.equal(pending.length, 1, "one pending task for the refused job's project/goal");
  const t = pending[0];
  assert.equal(t.task, "fix the widget");
  assert.deepEqual(t.files, ["bin/widget.mjs", "bin/widget.test.mjs"]);
  assert.equal(t.agent, "", "no agent pin: judge() picks a different one");
  assert.equal(t.title, "Widget fix");
  assert.deepEqual(t.items, [2]);
  assert.equal(t.goal, "g1");

  // A second sweep never requeues it again.
  const r2 = run("jobs");
  assert.equal(r2.status, 0, `second constance jobs failed: ${r2.stderr}`);
  assert.equal(pendingTasks(proj, storeDir, "g1").length, 1, "still exactly one pending task");

  console.log("constance-refusal.handoff: ok");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
