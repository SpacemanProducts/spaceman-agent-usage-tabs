// A running job the stuck check already flagged (j.stuck set) that then finishes
// by itself — its done file exists — is a false alarm: sweep() must finish it
// with doneSource "done-file", clear stuck and activity (finishJob in
// constance-stuck.mjs), and recordFalseAlarm() must stamp stuckFalseAlarm on it.
// A running job that was never flagged finishes the same way but records no
// false alarm. End to end in a scratch state dir: seed jobs.json, run
// `constance jobs` (its sweep), read jobs.json back.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
// Everything lives under one scratch root; fake HOME and XDG_STATE_HOME point
// into it so the CLI's state dir is <root>/state/omarchy/agent-usage-tabs.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-sweep-stuck-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-sweep-stuck-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const fakeHome = path.join(root, "home"), state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");   // openStore's dir: jobs.json lives here
const proj = path.join(root, "proj");            // the "project folder" the jobs ran in
const tmp = path.join(root, "tmp");
for (const d of [fakeHome, tabs, storeDir, proj, tmp, path.join(proj, ".constance")]) fs.mkdirSync(d, { recursive: true });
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

// Both jobs look like real running jobs whose agent already exited: a dead pid,
// a log file, and a done file in <proj>/.constance/ (jobDoneDir falls back to
// j.dir when there is no worktree/tmp). Job 1 carries the stuck flag and its
// activity record; job 2 is the same minus the flag.
const deadPid = spawnSync("true").pid || 999999;
const base = { agent: "grok", status: "running", dir: proj, files: [], task: "sweep stuck check", startedAt: Date.now() - 60e3, pid: deadPid };
const jobs = [
  { ...base, id: 1, stuck: { kind: "idle", reason: "quiet for 20 min", at: Date.now() - 30e3 }, activity: { sig: "abc123", at: Date.now() - 60e3, checkedAt: Date.now() - 30e3 } },
  { ...base, id: 2 },
];
fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal: null, jobs, next: 3, guards: {} }, null, 2) + "\n");
fs.writeFileSync(path.join(proj, ".constance", "done-1.json"), JSON.stringify({ summary: "stuck job finished anyway", commit: "", files: [] }));
fs.writeFileSync(path.join(proj, ".constance", "done-2.json"), JSON.stringify({ summary: "plain job finished", commit: "", files: [] }));

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });

try {
  const r = run("jobs"); // jobsCmd() runs sweep() first
  assert.equal(r.status, 0, `constance jobs failed: ${r.stderr}`);

  const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
  const j1 = after.find((j) => j.id === 1), j2 = after.find((j) => j.id === 2);
  assert.ok(j1 && j2, "both jobs still in jobs.json");

  // The flagged job: finished from its done file, flag and activity gone,
  // exactly one false-alarm stamp.
  assert.equal(j1.status, "finished");
  assert.equal(j1.doneSource, "done-file");
  assert.equal(j1.stuck, undefined, "stuck flag cleared on finish");
  assert.equal(j1.activity, undefined, "activity record cleared on finish");
  assert.ok(j1.stuckFalseAlarm && Number.isFinite(j1.stuckFalseAlarm.at), "recordFalseAlarm stamped stuckFalseAlarm");
  assert.match(j1.summary || "", /stuck job finished anyway/);

  // The unflagged job: same finish, no false-alarm record.
  assert.equal(j2.status, "finished");
  assert.equal(j2.doneSource, "done-file");
  assert.equal(j2.stuckFalseAlarm, undefined, "no false alarm for a job that was never flagged");
  assert.match(j2.summary || "", /plain job finished/);

  const alarms = after.filter((j) => j.stuckFalseAlarm).length;
  assert.equal(alarms, 1, "exactly one false alarm recorded");

  console.log("constance-sweep.stuck: ok");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
