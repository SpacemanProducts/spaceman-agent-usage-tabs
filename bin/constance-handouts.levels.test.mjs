// constance-handouts.levels.test.mjs — the sandbox-level wiring in launchJob()
// (bin/constance-handouts.mjs, constance-levels.mjs): a project-folder job asks
// resolveLevel for its agent+folder and launches strict (today's bwrap),
// extended (extra read-only binds via --ro-bind-try) or host (no sandbox at
// all, logged); a copy job is always strict. job-log.jsonl gets one record per
// launch with the level and an honest (never guessed) model. Everything lives
// in mktemp dirs with a fake HOME/XDG_STATE_HOME; a fake /proc reports a calm
// machine and a fake `devin` in the fake home's .local/bin exits at once, so
// real launches leave nothing running and no real agent CLI is ever run.
// Run: node bin/constance-handouts.levels.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Scratch under /var/tmp (the worktree area), else /run, else the tmp dir.
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-levels-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const wts = path.join(root, "wts"), tmp = path.join(root, "tmp");
const settingsFile = path.join(tabs, "settings.json");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(proj0, { recursive: true }); fs.mkdirSync(wts, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
// The fake agent lives in the fake home's .local/bin — HOME_RO binds it
// read-only into every worker sandbox, and ENV.PATH puts it first for host
// launches too, so `devin` resolves everywhere and exits at once.
const bin = path.join(home, ".local", "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "devin"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.TMPDIR = tmp;
process.env.CONSTANCE_WORKTREES = wts;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
// A fake /proc: a calm machine with plenty of free memory, so copyRoom()
// never holds the copy job below — it really launches.
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");
process.env.CONSTANCE_PROC = proc;
// bwrap mounts a tmpfs at /run/user/<uid>; make the mountpoint exist (same as
// constance-handouts.repoclaim.test.mjs) so the sandbox can be built.
try { fs.mkdirSync(`/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}`, { recursive: true }); } catch {}

// A real git repo: the copy job's worktree is a real `git worktree add`.
execFileSync("git", ["init", "-q"], { cwd: proj0 });
execFileSync("git", ["-C", proj0, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj0, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj0, "a.txt"), "a\n");
execFileSync("git", ["-C", proj0, "add", "a.txt"]);
execFileSync("git", ["-C", proj0, "commit", "-qm", "init"]);
const proj = fs.realpathSync(proj0);

// An extra read-only path for the extended case: outside both the fake home
// and the project, exactly what badReadPath() accepts.
let extraBase = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); extraBase = fs.mkdtempSync(path.join(base, "constance-levels-extra-")); break; } catch {}
}
assert.ok(extraBase, "no writable scratch dir for the extraRead path");

// Devin judges available (fresh reading, every meter under the red line, still
// inside its free window). Practice mode OFF so handOut really launches;
// settings.json is rewritten per case because launchJob reads it fresh.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));
const setLevels = (levels) => fs.writeFileSync(settingsFile, JSON.stringify({
  constancePractice: false,
  constanceFirstRunDone: true,
  constanceDevinPlanQuota: true,
  ...(levels === undefined ? {} : { constanceSandboxLevels: levels }),
}));

// The sandbox argv inside the launch wrapper: box.cmd is
// ["sh","-c",<script>,"sh", <program>, ...], so the real program starts at
// index 4 for a sandboxed job and index 0 for a host one.
const programAt = (rec) => rec.command[4];
const flagsFrom = (rec) => rec.command.slice(rec.command.indexOf("bwrap"));

let store = null;
try {
  const H = await import("./constance-handouts.mjs");
  store = (await import("./constance-ctx.mjs")).store;
  const { readLog: readJobLog } = await import("./constance-joblog.mjs");

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 10;
  });

  const lastJob = (id) => store.read().jobs.find((j) => j.id === id);
  const lastRecord = () => {
    const recs = readJobLog(store.dir).records;
    assert.ok(recs.length, "job-log.jsonl has at least one record");
    return recs[recs.length - 1];
  };

  // ---- (a) no constanceSandboxLevels: strict, bwrap, no --ro-bind-try ----
  setLevels(undefined);
  const a = H.handOut({ agent: "devin", task: "strict default", files: [] });
  const ja = lastJob(a.job.id);
  assert.equal(ja.status, "running");
  assert.equal(ja.sandboxLevel, "strict");
  assert.ok(ja.levelWhy, "strict says why");
  {
    const rec = lastRecord();
    assert.equal(rec.id, ja.id);
    assert.equal(rec.sandboxLevel, "strict");
    assert.equal(rec.command[0], "sh", "sandboxed launches go through the sh wrapper");
    assert.equal(programAt(rec), "bwrap", "the sandboxed command runs bwrap");
    assert.ok(!rec.command.includes("--ro-bind-try"), "strict has no extra read binds");
  }

  // ---- (b) a valid extended entry for this agent+project: --ro-bind-try ----
  setLevels([{ agent: "devin", project: proj, level: "extended", extraRead: [extraBase] }]);
  const b = H.handOut({ agent: "devin", task: "extended read", files: [] });
  const jb = lastJob(b.job.id);
  assert.equal(jb.status, "running");
  assert.equal(jb.sandboxLevel, "extended");
  {
    const rec = lastRecord();
    assert.equal(rec.sandboxLevel, "extended");
    const argv = flagsFrom(rec);
    const i = argv.indexOf("--ro-bind-try");
    assert.ok(i > 0, "extended binds its extraRead paths with --ro-bind-try");
    assert.equal(argv[i + 1], path.resolve(extraBase), "the extraRead dir is bound read-only");
    assert.equal(argv[i + 2], path.resolve(extraBase));
  }

  // ---- (c) a valid host entry for this agent+project folder: no sandbox ----
  const hostEntry = { agent: "devin", project: proj, level: "host", setAt: Date.now(), expiresAt: Date.now() + 3600e3 };
  setLevels([hostEntry]);
  const c = H.handOut({ agent: "devin", task: "host run", files: [] });
  const jc = lastJob(c.job.id);
  assert.equal(jc.status, "running");
  assert.equal(jc.sandboxLevel, "host");
  {
    const rec = lastRecord();
    assert.equal(rec.sandboxLevel, "host");
    assert.notEqual(rec.command[0], "bwrap", "a host job does not run under bwrap");
    assert.ok(!rec.command.includes("bwrap"), "no bwrap anywhere in a host command");
    assert.equal(rec.command[0], "devin", "the host job runs the agent's own launch command");
  }
  assert.ok(store.readLog().some((l) => l.kind === "host" && l.job === jc.id),
    "the host run is logged by kind 'host' naming the job");

  // ---- (d) the same host entry, but a copy job: always strict -------------
  const d = H.handOut({ agent: "devin", task: "copy stays strict", files: ["copy-d.txt"] });
  const jd = lastJob(d.job.id);
  assert.equal(jd.status, "running");
  assert.ok(jd.worktree, "the copy job got its own worktree");
  assert.equal(jd.sandboxLevel, "strict", "a copy never takes the host level");
  assert.equal(jd.levelWhy, "copies always run in the standard sandbox");
  {
    const rec = lastRecord();
    assert.equal(rec.id, jd.id);
    assert.equal(rec.sandboxLevel, "strict");
    assert.equal(programAt(rec), "bwrap", "the copy still launches inside bwrap");
  }

  // ---- (e) a malformed host entry (no expiresAt): strict, never host ------
  setLevels([{ agent: "devin", project: proj, level: "host", setAt: Date.now() }]);
  const e = H.handOut({ agent: "devin", task: "malformed level", files: [] });
  const je = lastJob(e.job.id);
  assert.equal(je.status, "running");
  assert.equal(je.sandboxLevel, "strict", "a host entry without expiresAt is unusable");
  assert.notEqual(je.sandboxLevel, "host");
  {
    const rec = lastRecord();
    assert.equal(rec.sandboxLevel, "strict");
    assert.equal(programAt(rec), "bwrap");
  }

  // ---- (f) job-log.jsonl: one record per launch, level set, model honest ---
  const recs = readJobLog(store.dir).records;
  assert.equal(recs.length, 5, "one job-log record per launch (a-e)");
  for (const rec of recs) {
    assert.ok(rec.sandboxLevel, `record for job ${rec.id} has sandboxLevel`);
    // jobRecord renders "no model" as "unknown" — never guessed (null in,
    // "unknown" out, per constance-joblog.mjs).
    assert.equal(rec.model, "unknown", `record for job ${rec.id} carries no guessed model`);
  }
  assert.deepEqual(recs.map((r) => r.sandboxLevel), ["strict", "extended", "host", "strict", "strict"]);
} finally {
  // Detached job children (bwrap/sh/fake agent) and `git worktree remove` can
  // still hold files under root for a moment after the run: wait for every
  // recorded job pid to exit, then remove with retries.
  try {
    const pids = (store ? store.read().jobs : []).map((j) => j.pid).filter((p) => Number.isInteger(p) && p > 0);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const alive = pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
      if (!alive.length) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch {}
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.rmSync(extraBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log("constance-handouts.levels: tests passed");
