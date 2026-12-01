// A landing re-armed after "branch kept moving during landing" is retried by a
// later sweep (any `jobs` call) once its cooldown passes, and not before.
// Scratch repo, state and HOME under one mkdtemp dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-rearm-"));
const home = path.join(root, "home"), state = path.join(root, "state"), repo = path.join(root, "repo");
const worktree = path.join(root, "wt");
const storeDir = path.join(state, "omarchy/agent-usage-tabs/constance");
for (const d of [home, repo, storeDir]) fs.mkdirSync(d, { recursive: true });
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "t@t"); git(repo, "config", "user.name", "t");
fs.mkdirSync(path.join(repo, ".constance"));
fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "test: true\n");
git(repo, "add", ".constance/rules.md"); git(repo, "commit", "-qm", "init");
git(repo, "worktree", "add", "-q", "-b", "constance/job-1", worktree);
fs.writeFileSync(path.join(worktree, "f1.txt"), "one\n");
git(worktree, "add", "f1.txt"); git(worktree, "commit", "-qm", "f1");

const jobsFile = path.join(storeDir, "jobs.json");
const job = { id: 1, agent: "devin", worker: "Devin 1", status: "finished", dir: repo, worktree,
  branch: "constance/job-1", files: ["f1.txt"], guardChecked: true, finishedAt: Date.now(),
  selfMergeTried: true, landRearms: 1, mergeError: "branch kept moving during landing" };
const write = (landRearmAt) => fs.writeFileSync(jobsFile, JSON.stringify({ goal: null, next: 2, guards: {}, jobs: [{ ...job, landRearmAt }] }));
const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_CONFIG_HOME: path.join(root, "config"),
  XDG_CACHE_HOME: path.join(root, "cache"), XDG_DATA_HOME: path.join(home, ".local", "share"), CONSTANCE_NO_NOTIFY: "1" };
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8", timeout: 60000 });
const read = () => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  write(Date.now() + 3600e3);
  assert.equal(run("jobs").status, 0);
  assert.equal(read().status, "finished", "nothing retries during the cooldown");
  assert.ok(!read().selfMerging);

  write(Date.now() - 1000);
  const deadline = Date.now() + 60000;
  while (read().status !== "merged") {
    assert.equal(run("jobs").status, 0);
    assert.ok(Date.now() < deadline, `never retried: ${JSON.stringify(read())}`);
    await sleep(300);
  }
  assert.equal(fs.readFileSync(path.join(repo, "f1.txt"), "utf8"), "one\n");

  git(repo, "worktree", "add", "-q", "-b", "constance/job-2", worktree);
  write(Date.now() + 3600e3);
  assert.equal(run("stop").status, 0);
  assert.equal(read().landRearmAt, undefined, "stop cancels the pending retry");
} finally {
  await sleep(300);
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.rearm: tests passed");
