// constance-instances.wire.test.mjs — the item-8 wire test: two Constance
// instances handing out in the real world. With practice mode on, one
// `delegate` runs under CONSTANCE_INSTANCE unset (instance A) and one under
// "B", each in its own child process against its own state dir under one
// XDG_STATE_HOME. Their job ids, branches and practiceWorktree paths must
// differ — ids come from the one shared counter, A keeps the plain
// constance/job-N naming and worktree path, B gets constance-b/job-N under
// <worktrees>/b/. Practice mode means nothing launches: the prompt is only
// logged. Everything lives in a mktemp root and is removed afterwards.
// Run: node bin/constance-instances.wire.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;

// Scratch root under /var/tmp first: worktrees and state dirs must be visible
// to any later sandboxed run (same rule as constance-testkit.mjs).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-wire-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");

try {
  const state = path.join(root, "state"), home = path.join(root, "home");
  const worktrees = path.join(root, "worktrees"), proj = path.join(root, "proj");
  const tabs = path.join(state, "omarchy/agent-usage-tabs");
  for (const d of [tabs, home, worktrees, proj]) fs.mkdirSync(d, { recursive: true });
  const git = (...a) => spawnSync("git", ["-C", proj, ...a], { encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  fs.writeFileSync(path.join(proj, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");

  // Practice mode on (a handout is born finished, nothing launches), and a
  // fresh data.json with one available copy agent so handOut's judge passes.
  // freshData() sees a fresh generatedAt and never runs the collector.
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
    constancePractice: true, constanceDevinPlanQuota: true,
  }));
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  ] }));
  fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
    devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
  }));

  // A running goal in each instance's own jobs.json: A's is the unchanged
  // base dir, B's the -b sibling (constance-instances.stateDir).
  const goal = { id: "g-wire", text: "instance wire goal", dir: proj, status: "running", startedAt: Date.now() };
  const instDirs = { A: path.join(tabs, "constance"), B: path.join(tabs, "constance-b") };
  for (const d of Object.values(instDirs)) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "jobs.json"), JSON.stringify({ goal, jobs: [], next: 1, guards: {} }));
  }

  // One child process per instance. CONSTANCE_* is stripped first so nothing
  // leaks in from a parent Constance run; only the instance id differs.
  const envFor = (inst) => {
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(home, ".local/share"), CONSTANCE_WORKTREES: worktrees };
    for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
    env.CONSTANCE_WORKTREES = worktrees;
    if (inst) env.CONSTANCE_INSTANCE = inst;
    return env;
  };
  const handOut = (inst, file) => spawnSync(process.execPath,
    [CLI, "delegate", "--agent", "devin", "--task", `wire task for ${file}`, "--files", file],
    { env: envFor(inst), encoding: "utf8", timeout: 120e3 });

  // A first, then B: B's shared counter seeds from every instance's jobs.json,
  // so it must see the job A just wrote.
  const rA = handOut(null, "wire-a.txt"), rB = handOut("B", "wire-b.txt");
  assert.equal(rA.status, 0, `instance A delegate failed: ${rA.stderr}${rA.stdout}`);
  assert.equal(rB.status, 0, `instance B delegate failed: ${rB.stderr}${rB.stdout}`);
  assert.match(rA.stdout, /Practice job \d+/, "A's handout was a practice job");
  assert.match(rB.stdout, /Practice job \d+/, "B's handout was a practice job");

  const jobOf = (dir) => {
    const d = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8"));
    assert.equal(d.jobs.length, 1, `${dir} holds exactly its one job`);
    return d.jobs[0];
  };
  const jobA = jobOf(instDirs.A), jobB = jobOf(instDirs.B);
  assert.equal(jobA.status, "finished"); assert.equal(jobB.status, "finished");

  // The whole point: separate instances never mint the same job.
  assert.notEqual(jobA.id, jobB.id, `job ids collide across instances: both are ${jobA.id}`);
  assert.notEqual(jobA.practiceBranch, jobB.practiceBranch, "branches collide across instances");
  assert.notEqual(jobA.practiceWorktree, jobB.practiceWorktree, "practice worktrees collide across instances");

  // A keeps today's naming exactly: constance/job-N at the worktree root.
  assert.equal(jobA.practiceBranch, `constance/job-${jobA.id}`);
  assert.equal(jobA.practiceWorktree, path.join(worktrees, `job-${jobA.id}`));
  // B's carry its instance: constance-b/job-N under <worktrees>/b/.
  assert.equal(jobB.practiceBranch, `constance-b/job-${jobB.id}`);
  assert.equal(jobB.practiceWorktree, path.join(worktrees, "b", `job-${jobB.id}`));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-instances.wire: ok");
