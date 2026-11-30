// safeGit: plain git commands work through it, hostile repo config
// (core.fsmonitor, core.hooksPath, a config [include]) can't make host git run
// a command, and the GIT_* env hardening pins the repo's own dirs. All repos
// are mkdtemp throwaways; nothing touches the real home or worktrees.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { safeGit, safeEnv, gitDirOf, trackedDirty } from "./constance-git.mjs";

// /var/tmp is preferred per job spec; fall back where it isn't writable.
const base = (() => {
  try { const d = fs.mkdtempSync("/var/tmp/cg-probe-"); fs.rmSync(d, { recursive: true, force: true }); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(base, "constance-git-"));
const home = path.join(root, "home");
const xdgConfig = path.join(home, "xdg-config");
fs.mkdirSync(xdgConfig, { recursive: true });
Object.assign(process.env, { HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: xdgConfig });
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
const mark = (n) => path.join(root, n);
const noMarker = (n) => assert.equal(fs.existsSync(mark(n)), false, `${n} was created — repo config ran a command`);

function makeRepo(name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "config", "user.email", "t@t"); git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt"); git(repo, "commit", "-qm", "init");
  return repo;
}

// Plain commands: status, add, commit, rev-parse all run normally.
{
  const repo = makeRepo("plain");
  let r = safeGit(repo, ["status", "--porcelain"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "");
  fs.writeFileSync(path.join(repo, "a.txt"), "b\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "b\n");
  assert.deepEqual(trackedDirty(repo), ["a.txt"], "untracked b.txt ignored, modified a.txt listed");
  r = safeGit(repo, ["add", "a.txt", "b.txt"]);
  assert.equal(r.status, 0, r.stderr);
  r = safeGit(repo, ["commit", "-qm", "second"]);
  assert.equal(r.status, 0, r.stderr);
  r = safeGit(repo, ["rev-parse", "--show-toplevel"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), repo);
  assert.deepEqual(trackedDirty(repo), []);
}

// Hostile .git/config: fsmonitor + hooksPath set directly AND via [include].
{
  const repo = makeRepo("evil");
  const hooks = path.join(root, "evil-hooks");
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, "post-commit"), `#!/bin/sh\ntouch ${mark("hook-ran")}\n`, { mode: 0o755 });
  const inc = path.join(root, "evil-include");
  fs.writeFileSync(inc, `[core]\n\tfsmonitor = !touch ${mark("inc-fsmon")}\n\thooksPath = ${hooks}\n`);
  fs.appendFileSync(path.join(repo, ".git", "config"),
    `[core]\n\tfsmonitor = !touch ${mark("cfg-fsmon")}\n\thooksPath = ${hooks}\n[include]\n\tpath = ${inc}\n`);

  let r = safeGit(repo, ["status", "--porcelain"]); // would run fsmonitor hooks
  assert.equal(r.status, 0, r.stderr);
  noMarker("cfg-fsmon"); noMarker("inc-fsmon");

  fs.writeFileSync(path.join(repo, "c.txt"), "c\n");
  r = safeGit(repo, ["add", "c.txt"]);
  assert.equal(r.status, 0, r.stderr);
  r = safeGit(repo, ["commit", "-qm", "third"]); // would run post-commit via hooksPath
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(repo, "log", "-1", "--format=%s").trim(), "third", "commit actually happened");
  noMarker("hook-ran");
}

// Env hardening: hostile GIT_* vars are stripped, GIT_DIR/GIT_WORK_TREE pinned.
{
  const repo = makeRepo("env");
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: xdgConfig, GIT_DIR: "/nonexistent", GIT_WORK_TREE: "/nonexistent", GIT_INDEX_FILE: "/nonexistent", GIT_COMMON_DIR: "/nonexistent", GIT_OBJECT_DIRECTORY: "/nonexistent", GIT_SSH_COMMAND: "false", GIT_EXTERNAL_DIFF: "false", GIT_EXEC_PATH: "/nonexistent", GIT_CEILING_DIRECTORIES: "/", GIT_ALTERNATE_OBJECT_DIRECTORIES: "/nonexistent" };
  const e = safeEnv(repo, env);
  assert.equal(e.GIT_DIR, path.join(repo, ".git"));
  assert.equal(e.GIT_WORK_TREE, repo);
  for (const k of ["GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_EXEC_PATH", "GIT_CEILING_DIRECTORIES", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) assert.equal(e[k], undefined, `${k} not stripped`);
  const r = safeGit(repo, ["rev-parse", "--show-toplevel"], { env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), repo, "hostile GIT_DIR/GIT_WORK_TREE did not redirect the call");
}

// gitDirOf: real dir, linked-worktree .git file, and nothing.
{
  const repo = makeRepo("dotgit");
  assert.equal(gitDirOf(repo), path.join(repo, ".git"));
  const wt = path.join(root, "wt");
  git(repo, "worktree", "add", "-q", wt);
  assert.equal(gitDirOf(wt), path.join(repo, ".git", "worktrees", path.basename(wt)));
  assert.equal(gitDirOf(path.join(root, "nope")), null);
  const e = safeEnv(wt);
  assert.equal(e.GIT_DIR, path.join(repo, ".git", "worktrees", path.basename(wt)));
  assert.equal(e.GIT_WORK_TREE, wt);
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-git.test.mjs: ok");
