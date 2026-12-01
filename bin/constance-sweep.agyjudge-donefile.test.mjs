// An antigravity job that wrote its done file is still judged on its job log
// (agyJudgeFail in constance.mjs): the done file is the worker's own claim,
// so a failed/denied JSON result in the log fails the job even though it
// "finished". Reported token counts are kept as tokens.n. A non-antigravity
// done-file job is never judged. End to end in a scratch state dir: seed
// jobs.json with dead pids, log files and done files, run `constance jobs`
// (its sweep), read jobs.json back.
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
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-sweep-agyjudge-donefile-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-sweep-agyjudge-donefile-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const fakeHome = path.join(root, "home"), state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");   // openStore's dir: jobs.json lives here
const proj = path.join(root, "proj");            // the "project folder" the jobs ran in
const tmp = path.join(root, "tmp");
const logs = path.join(root, "logs");
const doneDir = path.join(proj, ".constance");   // jobDoneDir for a job with dir=proj
for (const d of [fakeHome, tabs, storeDir, proj, tmp, logs, doneDir]) fs.mkdirSync(d, { recursive: true });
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

// Three jobs, all running with a dead pid AND a valid done file, so each
// finishes with doneSource "done-file". The antigravity ones are then judged
// on their log anyway; the grok one carries the same failing log and must
// pass through untouched.
const deadPid = spawnSync("true").pid || 999999;
const writeLog = (name, text) => { const f = path.join(logs, name); fs.writeFileSync(f, text); return f; };
const writeDone = (id) => fs.writeFileSync(path.join(doneDir, `done-${id}.json`), JSON.stringify({ summary: `job ${id} done-file check`, commit: "", files: [] }));
const base = { status: "running", dir: proj, files: [], task: "agy judge done-file check", startedAt: Date.now() - 60e3, pid: deadPid };
const jobs = [
  // 1: agy wrote a done file but its log reports a denied status -> failed,
  //    reviewNote is the judge's why.
  { ...base, id: 1, agent: "antigravity", log: writeLog("agy-denied-done.log", `Run finished.\n{"status":"denied","text":"approval required for that command"}\n`) },
  // 2: done file plus an ok JSON status with reported usage -> stays finished,
  //    tokens.n is numeric.
  { ...base, id: 2, agent: "antigravity", log: writeLog("agy-ok-done.log", `Run finished.\n{"status":"success","text":"task complete","usage":{"input_tokens":100,"output_tokens":23,"total_tokens":123}}\n`) },
  // 3: a grok job with the same denied-style log -> finished normally, judge
  //    never runs.
  { ...base, id: 3, agent: "grok", log: writeLog("grok-denied-done.log", `Run finished.\n{"status":"denied","text":"approval required for that command"}\n`) },
];
for (const id of [1, 2, 3]) writeDone(id);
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

  // Done file but denied JSON status: failed via the judge, reason kept in
  // reviewNote.
  const j1 = byId(1);
  assert.equal(j1.status, "failed");
  assert.equal(j1.doneSource, "done-file");
  assert.match(j1.reviewNote || "", /denied/, `reviewNote should carry the judge's why, got: ${j1.reviewNote}`);

  // Done file plus ok JSON with usage: stays finished, reported tokens kept as
  // tokens.n.
  const j2 = byId(2);
  assert.equal(j2.status, "finished");
  assert.equal(j2.doneSource, "done-file");
  assert.ok(j2.tokens && Number.isFinite(j2.tokens.n), `tokens.n should be numeric, got: ${JSON.stringify(j2.tokens)}`);
  assert.equal(j2.tokens.n, 123);

  // Same denied-style log on a grok job: agyJudgeFail returns null, normal
  // done-file finish.
  const j3 = byId(3);
  assert.equal(j3.status, "finished");
  assert.equal(j3.doneSource, "done-file");
  assert.equal(j3.reviewNote, undefined, "grok job must not be judged");

  console.log("constance-sweep.agyjudge-donefile: ok");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
