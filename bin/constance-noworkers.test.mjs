// bin/constance-noworkers.test.mjs — the no-workers warning.
// Unit: noWorkersLine for no workers, one worker and many (and rows that are
// not workers must not count). End to end in a mktemp fake HOME with a fake
// `claude` brain that only sleeps: with no worker available the start reply,
// the log, board.noWorkers (before a goal starts) and the Now line (while it
// runs) all say it; with Devin available as a worker none of them do.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { noWorkersLine, workerCount } from "./constance-noworkers.mjs";

const LINE = "No free workers: the Lead Chef will do all the work and spend Claude tokens.";

// ---------------------------------------------------------------- unit
assert.equal(noWorkersLine([]), LINE, "no agents at all: warn");
assert.equal(noWorkersLine(undefined), LINE, "a missing list: warn");
assert.equal(noWorkersLine([{ id: "kilo", available: false }, { id: "claude", available: false }]), LINE, "nobody available: warn");
assert.equal(noWorkersLine([{ id: "devin", available: true }]), "", "one worker: no warning");
assert.equal(noWorkersLine([{ id: "devin", available: true }, { id: "grok", available: true }, { id: "kilo", available: true }, { id: "codex", available: false }]), "", "many workers: no warning");
assert.equal(workerCount([{ id: "devin", available: true }, { id: "grok", available: true }, { id: "x", available: "yes" }, null]), 2, "only available === true counts");
assert.equal(noWorkersLine([], { brainName: "Codex" }), "No free workers: the Lead Chef will do all the work and spend Codex tokens.");

// ---------------------------------------------------------------- end to end
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-noworkers-")); break; } catch {}
}
assert.ok(root && path.isAbsolute(root));
const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const fakeHome = path.join(root, "home"), state = path.join(root, "state"), bin = path.join(root, "bin"), repo = path.join(root, "repo");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
for (const d of [tabs, bin, repo, path.join(fakeHome, "Projects"), path.join(root, "tmp")]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");
const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const claude = { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] };
const devin = { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] };
const writeData = (agents) => fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));
writeData([claude]);
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({ devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] } }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true }));
// Fake brain and helpers: nothing real ever runs.
fs.writeFileSync(path.join(bin, "claude"), "#!/bin/bash\nsleep 600\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "busctl"), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "notify-send"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "devin"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
const proc = path.join(root, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");
const env = { ...process.env, HOME: fakeHome, SQUAD_PROJECTS: path.join(fakeHome, "Projects"), XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), PATH: `${bin}:${process.env.PATH}`, CONSTANCE_PROC: proc, CONSTANCE_WORKTREES: path.join(root, "worktrees"), TMPDIR: path.join(root, "tmp") };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });
const board = () => { const r = run("status"); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).board; };

const rootProcs = () => {
  const hits = [];
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { if (fs.readFileSync(`/proc/${d}/cmdline`, "utf8").includes(root) || fs.readFileSync(`/proc/${d}/environ`, "utf8").includes(root)) hits.push(Number(d)); } catch {}
  }
  return hits;
};
const cleanup = async () => {
  try { run("stop"); } catch {}
  const end = Date.now() + 20000;
  while (Date.now() < end && rootProcs().length) await new Promise((r) => setTimeout(r, 250));
  for (const pid of rootProcs()) { try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} } }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
};

try {
  // Before a goal starts, no workers: the goal box's line is set, the Now line doesn't carry it.
  let b = board();
  assert.equal(b.noWorkers, LINE, "board.noWorkers before a goal");
  assert.ok(!b.now.includes(LINE), `no goal yet: the Now line stays as it was: ${b.now}`);

  // Starting the goal says it in the reply and the log.
  const r = run("start", "--dir", repo, "--goal", "no workers check");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(LINE), `start reply should warn: ${r.stdout}`);
  const log = fs.readFileSync(path.join(tabs, "constance", "log.jsonl"), "utf8");
  assert.ok(log.includes(LINE), "the warning is in the log");

  // While it runs: on the Now line.
  b = board();
  assert.ok(b.now.includes(LINE), `running goal: the Now line warns: ${b.now}`);

  // One worker (Devin) available: no warning anywhere.
  writeData([claude, devin]);
  b = board();
  assert.equal(b.noWorkers, "", "a worker is available: no board.noWorkers");
  assert.ok(!b.now.includes(LINE), `a worker is available: the Now line is quiet: ${b.now}`);

  console.log("constance-noworkers: ok");
} finally {
  await cleanup();
}
