// An antigravity job whose process exited without a done file finishes with
// doneSource "exit"; the sweep then judges its log with judgeResult
// (bin/agy-headless.mjs) via agyJudgeFail in constance.mjs. A failed verdict
// marks the job failed with the judge's reason in reviewNote; reported token
// counts are kept as tokens.n. Other agents' exit-finished jobs are never
// judged. End to end in a scratch state dir: seed jobs.json with dead pids and
// log files, run `constance jobs` (its sweep), read jobs.json back.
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
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-sweep-agyjudge-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-sweep-agyjudge-"));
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

// Four jobs, all running with a dead pid and no done file, so each finishes
// with doneSource "exit". The antigravity ones are then judged on their log;
// the grok one carries the same prose log and must pass through untouched.
const deadPid = spawnSync("true").pid || 999999;
const prose = "Working on the task.\nMade the edits.\nAll done, nothing else to report.\n";
const writeLog = (name, text) => { const f = path.join(logs, name); fs.writeFileSync(f, text); return f; };
const base = { status: "running", dir: proj, files: [], task: "agy judge check", startedAt: Date.now() - 60e3, pid: deadPid };
const jobs = [
  // 1: agy reported a denied status -> failed, reviewNote is the judge's why.
  { ...base, id: 1, agent: "antigravity", log: writeLog("agy-denied.log", `Run finished.\n{"status":"denied","text":"approval required for that command"}\n`) },
  // 2: prose only, no JSON result -> failed ("no JSON result object on stdout").
  { ...base, id: 2, agent: "antigravity", log: writeLog("agy-prose.log", prose) },
  // 3: success JSON with reported usage -> stays finished, tokens.n is numeric.
  { ...base, id: 3, agent: "antigravity", log: writeLog("agy-ok.log", `Run finished.\n{"status":"success","text":"task complete","usage":{"input_tokens":100,"output_tokens":23,"total_tokens":123}}\n`) },
  // 4: a grok job with the same prose log -> finished normally, judge never runs.
  { ...base, id: 4, agent: "grok", log: writeLog("grok-prose.log", prose) },
];
fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal: null, jobs, next: 5, guards: {} }, null, 2) + "\n");

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });

try {
  const r = run("jobs"); // jobsCmd() runs sweep() first
  assert.equal(r.status, 0, `constance jobs failed: ${r.stderr}`);

  const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
  const byId = (id) => after.find((j) => j.id === id);
  for (const id of [1, 2, 3, 4]) assert.ok(byId(id), `job ${id} still in jobs.json`);

  // Denied JSON status: failed via the judge, reason kept in reviewNote.
  const j1 = byId(1);
  assert.equal(j1.status, "failed");
  assert.equal(j1.doneSource, "exit");
  assert.match(j1.reviewNote || "", /denied/, `reviewNote should carry the judge's why, got: ${j1.reviewNote}`);

  // Prose-only log: no JSON result object -> failed.
  const j2 = byId(2);
  assert.equal(j2.status, "failed");
  assert.equal(j2.doneSource, "exit");
  assert.match(j2.reviewNote || "", /no JSON result object/, `reviewNote should say why, got: ${j2.reviewNote}`);

  // Success JSON with usage: stays finished, reported tokens kept as tokens.n.
  const j3 = byId(3);
  assert.equal(j3.status, "finished");
  assert.equal(j3.doneSource, "exit");
  assert.ok(j3.tokens && Number.isFinite(j3.tokens.n), `tokens.n should be numeric, got: ${JSON.stringify(j3.tokens)}`);
  assert.equal(j3.tokens.n, 123);

  // Same prose log on a grok job: agyJudgeFail returns null, normal exit finish.
  const j4 = byId(4);
  assert.equal(j4.status, "finished");
  assert.equal(j4.doneSource, "exit");
  assert.equal(j4.reviewNote, undefined, "grok job must not be judged");

  console.log("constance-sweep.agyjudge: ok");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
