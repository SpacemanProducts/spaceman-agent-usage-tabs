// Tests for constance-goalclaim.mjs: claimForGoal/releaseForGoal wrap the
// per-repo claims in constance-instances.mjs with goal-facing results. A
// real temp git repo, a shared-claims dir and a fake env live under a mktemp
// dir OUTSIDE /tmp (worker jobs get a private tmpfs there). Run:
// node bin/constance-goalclaim.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { claimForGoal, releaseForGoal } from "./constance-goalclaim.mjs";

const GIT_ENV = { GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
let root = "";
for (const base of ["/var/tmp", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-goalclaim-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-goalclaim-"));
try {
  const home = path.join(root, "home"), xdgConfig = path.join(root, "xdg-config"), xdgState = path.join(root, "xdg-state");
  for (const d of [home, xdgConfig, xdgState]) fs.mkdirSync(d, { recursive: true });
  const env = {
    ...process.env, ...GIT_ENV,
    HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    XDG_CONFIG_HOME: xdgConfig,
    XDG_STATE_HOME: xdgState,
  };
  const shared = path.join(root, "constance-shared");

  function gitRepo(name) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const g = (...args) => {
      const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    g("init", "-b", "main");
    g("commit", "--allow-empty", "-m", "init");
    return dir;
  }

  const repoDir = gitRepo("repo");

  // A claims the repo; B on the same repo is refused with a friendly message.
  const a = claimForGoal({ instance: "A", dir: repoDir, shared, pid: process.pid, env });
  assert.deepEqual(a, { ok: true, repo: a.repo });
  assert.ok(a.repo && a.repo.endsWith(`${path.sep}.git`), "claims resolve the git dir");

  const b = claimForGoal({ instance: "B", dir: repoDir, shared, pid: process.pid, env });
  assert.deepEqual(b, {
    ok: false,
    holder: "A",
    message: "This folder's git repo is already used by Constance A. Stop that goal first or pick another folder.",
  });

  // A folder that is not a git repo has nothing to claim.
  const plain = path.join(root, "plain");
  fs.mkdirSync(plain, { recursive: true });
  const p = claimForGoal({ instance: "B", dir: plain, shared, pid: process.pid, env });
  assert.deepEqual(p, { ok: true, repo: null });

  // releaseForGoal frees A's claim so B can take it.
  releaseForGoal({ instance: "A", dir: repoDir, shared, env });
  const b2 = claimForGoal({ instance: "B", dir: repoDir, shared, pid: process.pid, env });
  assert.equal(b2.ok, true);
  assert.equal(b2.repo, a.repo, "same repo claimed by B after A released");

  // releaseForGoal never throws on a non-git folder or an unclaimed repo.
  assert.doesNotThrow(() => releaseForGoal({ instance: "C", dir: plain, shared, env }));
  assert.doesNotThrow(() => releaseForGoal({ instance: "C", dir: gitRepo("other"), shared, env }));

  // A claim recorded under a dead pid does not block a new claim.
  const dead = spawnSync("true").pid;
  const { createHash } = await import("node:crypto");
  const file = path.join(shared, "repos", `${createHash("sha1").update(b2.repo).digest("hex")}.json`);
  fs.writeFileSync(file, JSON.stringify({ instance: "B", pid: dead, repo: b2.repo, at: Date.now() }));
  const c = claimForGoal({ instance: "C", dir: repoDir, shared, pid: process.pid, env });
  assert.equal(c.ok, true, "a dead holder's claim is taken over");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-goalclaim.test.mjs ok");
