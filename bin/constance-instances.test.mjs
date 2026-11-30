// Tests for constance-instances.mjs: instance state dirs, the shared job-id
// counter and per-repo claims. Everything lives in mktemp dirs; git repos are
// real temporary ones. Run: node bin/constance-instances.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { INSTANCES, stateDir, sharedDir, nextJobId, branchFor, worktreeFor, repoKey, claimRepo, releaseRepo } from "./constance-instances.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-instances-"));
// Scratch home for git children so nothing reads the real home folder.
const HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "constance-instances-home-"));
const XDG_CONFIG_HOME_DIR = path.join(HOME_DIR, "xdg-config");
fs.mkdirSync(XDG_CONFIG_HOME_DIR, { recursive: true });
process.on("exit", () => fs.rmSync(HOME_DIR, { recursive: true, force: true }));
const GIT_ENV = {
  ...process.env,
  HOME: HOME_DIR,
  XDG_CONFIG_HOME: XDG_CONFIG_HOME_DIR,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function gitRepo() {
  const dir = tmp();
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  g("init", "-b", "main");
  g("commit", "--allow-empty", "-m", "init");
  return { dir, g };
}

// --- instance dirs ---------------------------------------------------------
{
  const base = path.join(tmp(), "constance");
  assert.deepEqual(INSTANCES, ["A", "B", "C"]);
  assert.equal(stateDir("A", base), base, "A keeps the existing state dir");
  assert.equal(stateDir("B", base), `${base}-b`);
  assert.equal(stateDir("C", base), `${base}-c`);
  assert.equal(sharedDir(base), `${base}-shared`);
  assert.throws(() => stateDir("D", base), /unknown Constance instance/);
  assert.throws(() => branchFor("D", 1), /unknown Constance instance/);
  assert.throws(() => worktreeFor("D", 1), /unknown Constance instance/);
  assert.throws(() => claimRepo("D", ".", tmp()), /unknown Constance instance/);
  assert.throws(() => releaseRepo("D", ".", tmp()), /unknown Constance instance/);
}

// --- branches and worktrees ------------------------------------------------
{
  const env = { CONSTANCE_WORKTREES: path.join(tmp(), "wts") };
  assert.equal(branchFor("A", 7), "constance/job-7");
  assert.equal(branchFor("B", 7), "constance-b/job-7");
  assert.equal(branchFor("C", 7), "constance-c/job-7");
  assert.equal(worktreeFor("A", 7, env), path.join(env.CONSTANCE_WORKTREES, "job-7"), "A unchanged");
  assert.equal(worktreeFor("B", 7, env), path.join(env.CONSTANCE_WORKTREES, "b", "job-7"));
  assert.equal(worktreeFor("C", 7, env), path.join(env.CONSTANCE_WORKTREES, "c", "job-7"));
}

// --- the shared job-id counter ----------------------------------------------
{
  const root = tmp();
  const shared = sharedDir(path.join(root, "constance"));
  const dirs = ["a", "b", "c"].map((x) => stateDir(x.toUpperCase(), path.join(root, "constance")));
  fs.mkdirSync(dirs[0], { recursive: true });
  fs.mkdirSync(dirs[1], { recursive: true });
  // A used jobs 1..4 (next is 5); B has a stray job 9; C has no jobs.json.
  fs.writeFileSync(path.join(dirs[0], "jobs.json"), JSON.stringify({ goal: null, jobs: [{ id: 1 }, { id: 4 }], next: 5 }));
  fs.writeFileSync(path.join(dirs[1], "jobs.json"), JSON.stringify({ goal: null, jobs: [{ id: 9 }], next: 10 }));

  assert.equal(nextJobId(shared, dirs), 10, "seeded from the max job id across instances");
  assert.equal(nextJobId(shared, dirs), 11, "counter persists and increments");
  assert.equal(fs.existsSync(`${shared}/job-counter.lock`), false, "lock released");

  // A fresh shared dir seeds again from the same state dirs.
  const shared2 = sharedDir(path.join(tmp(), "other"));
  assert.equal(nextJobId(shared2, dirs), 10);

  // Empty state: first id is 1.
  const empty = [path.join(tmp(), "none-a"), path.join(tmp(), "none-b")];
  assert.equal(nextJobId(sharedDir(path.join(tmp(), "s")), empty), 1);
}

// --- repo claims ------------------------------------------------------------
{
  const shared = sharedDir(path.join(tmp(), "constance"));
  const { dir, g } = gitRepo();
  assert.ok(repoKey(dir).endsWith(`${path.sep}.git`), "repoKey resolves the common git dir");

  const a = claimRepo("A", dir, shared);
  assert.equal(a.repo, repoKey(dir));
  assert.throws(() => claimRepo("B", dir, shared), /already claimed by Constance A/);
  assert.throws(() => claimRepo("C", dir, shared), /already claimed/);

  // The same instance may re-claim (e.g. after a restart of its own loop).
  claimRepo("A", dir, shared);

  // A linked worktree shares the repo's common dir: still A's until released.
  const wt = path.join(tmp(), "wt");
  g("worktree", "add", "-b", "wt-branch", wt);
  assert.equal(repoKey(wt), repoKey(dir), "a worktree resolves to the same repo");
  assert.throws(() => claimRepo("B", wt, shared), /already claimed/);

  // releaseRepo by instance, then the repo is free for B.
  releaseRepo("A", dir, shared);
  const b = claimRepo("B", dir, shared);
  assert.throws(() => claimRepo("A", dir, shared), /already claimed by Constance B/);
  b.release();
  assert.doesNotThrow(() => claimRepo("C", dir, shared));

  // A claim whose pid is gone is stale and gets taken over.
  const dead = spawnSync("true").pid;
  const file = path.join(shared, "repos", `${createHash("sha1").update(repoKey(dir)).digest("hex")}.json`);
  fs.writeFileSync(file, JSON.stringify({ instance: "B", pid: dead, repo: repoKey(dir), at: Date.now() }));
  const stolen = claimRepo("A", dir, shared);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).instance, "A", "dead holder's claim taken over");
  stolen.release();
  assert.equal(fs.existsSync(file), false, "release removes the claim");
}
