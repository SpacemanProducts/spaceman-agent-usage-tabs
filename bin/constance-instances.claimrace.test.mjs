// Tests for the claim-race path in constance-instances.mjs: dropClaim() takes a
// stale claim over only when the file it renamed aside still holds the exact
// bytes that were judged stale; a live claim by another instance always throws
// 'already claimed', and release() removes only the claim it recorded.
// Everything lives in mktemp dirs; git repos are real temporary ones.
// Run: node bin/constance-instances.claimrace.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { repoKey, claimRepo, releaseRepo } from "./constance-instances.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-claimrace-"));

// A scratch "home" for every git this test can spawn — its own `git` calls and
// the module's safeGit calls inside claimRepo/repoKey (they default to
// process.env) — so nothing reads the real home folder's git config.
const ENV_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "constance-claimrace-env-"));
process.on("exit", () => fs.rmSync(ENV_DIR, { recursive: true, force: true }));
process.env.HOME = path.join(ENV_DIR, "home");
process.env.XDG_CONFIG_HOME = path.join(ENV_DIR, "xdg-config");
process.env.GIT_CONFIG_NOSYSTEM = "1";
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.XDG_CONFIG_HOME, { recursive: true });
const GIT_ENV = {
  ...process.env,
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
  return dir;
}

const claimFileFor = (dir, shared) =>
  path.join(shared, "repos", `${createHash("sha1").update(repoKey(dir)).digest("hex")}.json`);
const readClaimFile = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// A definitely-dead pid: `true` has already exited by the time we read it.
const deadPid = () => spawnSync("true").pid;

// A live pid that stays alive until we kill it.
function liveChild() {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  assert.ok(child.pid > 0);
  return child;
}

// (1) A claim file whose pid is dead is taken over by claimRepo.
{
  const dir = gitRepo();
  const shared = path.join(tmp(), "shared");
  const file = claimFileFor(dir, shared);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stale = { instance: "B", pid: deadPid(), repo: repoKey(dir), at: Date.now() };
  fs.writeFileSync(file, JSON.stringify(stale));

  const a = claimRepo("A", dir, shared);
  assert.equal(readClaimFile(file).instance, "A", "dead holder's claim taken over");
  a.release();
}

// (2) A live claim by another instance makes claimRepo throw 'already claimed'.
{
  const dir = gitRepo();
  const shared = path.join(tmp(), "shared");
  const child = liveChild();
  try {
    claimRepo("B", dir, shared, { pid: child.pid });
    assert.throws(() => claimRepo("A", dir, shared), /already claimed by Constance B/);
    // A different instance id is still refused; only the same instance may re-claim.
    assert.throws(() => claimRepo("C", dir, shared), /already claimed/);
  } finally {
    child.kill();
  }
}

// (3) claimRepo with opts.pid stores that pid; release() removes only its own claim.
{
  const dir = gitRepo();
  const shared = path.join(tmp(), "shared");
  const child = liveChild();
  try {
    const claim = claimRepo("A", dir, shared, { pid: child.pid });
    const file = claimFileFor(dir, shared);
    assert.equal(readClaimFile(file).pid, child.pid, "opts.pid recorded in the claim");

    // releaseRepo under a different pid leaves the claim alone.
    releaseRepo("A", dir, shared, { pid: deadPid() });
    assert.ok(fs.existsSync(file), "a mismatched pid does not release the claim");

    // The returned release() removes exactly this claim.
    claim.release();
    assert.equal(fs.existsSync(file), false, "release() removes its own claim");
  } finally {
    child.kill();
  }
}

// (4) After release, a second claim succeeds.
{
  const dir = gitRepo();
  const shared = path.join(tmp(), "shared");
  const first = claimRepo("A", dir, shared);
  first.release();
  const second = claimRepo("B", dir, shared);
  assert.equal(readClaimFile(claimFileFor(dir, shared)).instance, "B");
  second.release();
  assert.equal(fs.existsSync(claimFileFor(dir, shared)), false);
}

console.log("constance-instances.claimrace.test.mjs: ok");
