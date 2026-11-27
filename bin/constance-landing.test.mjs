// Tests for bin/constance-landing.mjs: the module loads, bindLandingDeps()
// accepts fakes, commitForJob() on a scratch git repo commits only the
// changed files inside the job's own list, and malformed job input is logged,
// never thrown. Everything runs under a mktemp fake HOME/XDG_STATE_HOME with
// scratch repos under /var/tmp; no agent is ever launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Scratch root: /var/tmp first, /tmp as fallback; everything is removed at the end.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-landing-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(fakeHome, { recursive: true });
process.env.HOME = fakeHome;
process.env.XDG_STATE_HOME = state;
process.env.GIT_AUTHOR_NAME = "constance-test";
process.env.GIT_AUTHOR_EMAIL = "constance-test@example.invalid";
process.env.GIT_COMMITTER_NAME = "constance-test";
process.env.GIT_COMMITTER_EMAIL = "constance-test@example.invalid";

try {
  const landing = await import("./constance-landing.mjs");
  const { bindLandingDeps, commitForJob, coversPath, isProtectedPath } = landing;
  assert.equal(typeof commitForJob, "function");
  assert.equal(typeof bindLandingDeps, "function");

  // bindLandingDeps accepts the fakes constance.mjs would bind (sweep/autoNext).
  bindLandingDeps({ sweep() {}, autoNext() { return ""; } });

  // A scratch git repo standing in for a job's folder (outside the project).
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q");
  git("config", "user.name", "constance-test");
  git("config", "user.email", "constance-test@example.invalid");
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  git("add", "-A"); git("commit", "-qm", "base");

  // Dirty state: one file inside the job's list, one outside it, one protected,
  // and one that was already dirty before the run (guardBefore.dirty).
  fs.writeFileSync(path.join(repo, "allowed.txt"), "new work\n");
  fs.writeFileSync(path.join(repo, "other.txt"), "not mine\n");
  fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "protected\n");
  fs.writeFileSync(path.join(repo, "preexisting.txt"), "dirty before\n");

  // The job as the store would hold it, so store.update records the commit.
  const cdir = path.join(state, "omarchy/agent-usage-tabs/constance");
  fs.mkdirSync(cdir, { recursive: true });
  const job = {
    id: 432, agent: "devin", worker: "devin", status: "finished", dir: repo,
    files: ["allowed.txt", "preexisting.txt", ".constance/"],
    guardBefore: { dirty: ["preexisting.txt"] }, summary: "did the work",
  };
  fs.writeFileSync(path.join(cdir, "jobs.json"), JSON.stringify({ goal: null, jobs: [job], next: 2, guards: {} }));

  assert.doesNotThrow(() => commitForJob(job));
  assert.ok(/^[0-9a-f]{40}$/.test(job.commit), "job.commit is the new HEAD");
  assert.equal(job.controllerCommit, true);

  const committed = git("show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean).sort();
  assert.deepEqual(committed, ["allowed.txt"], "only the listed, newly-changed file is committed");
  const stillDirty = git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3)).sort();
  assert.deepEqual(stillDirty, [".constance/", "other.txt", "preexisting.txt"]);

  const saved = JSON.parse(fs.readFileSync(path.join(cdir, "jobs.json"), "utf8")).jobs[0];
  assert.equal(saved.commit, job.commit);
  assert.equal(saved.controllerCommit, true);
  assert.deepEqual(saved.committedFiles, ["allowed.txt"]);

  // Pure helpers: exact entries, the "." wildcard and non-matches.
  assert.equal(coversPath(["src/a.js"], "src/a.js"), true);
  assert.equal(coversPath(["."], "any/where.txt"), true);
  assert.equal(coversPath(["src/a.js"], "src/b.js"), false);
  assert.equal(coversPath(["src"], "srcfile"), false);
  // Contract: an entry "names the path's folder" — the guard's inside() at
  // constance-guard.mjs:159 covers both nesting directions.
  assert.equal(coversPath(["src"], "src/a.js"), true, "a folder entry covers paths inside it");
  assert.equal(isProtectedPath(".git/config"), true);
  assert.equal(isProtectedPath(".constance/rules.md"), true);
  assert.equal(isProtectedPath("src/x.js"), false);

  // Malformed job input never throws — each bad call is caught and logged.
  for (const bad of [null, undefined, 42, "x", {}, { files: "nope" }, { files: ["a"], dir: path.join(root, "no-such-dir") }, { id: 1 }]) {
    assert.doesNotThrow(() => commitForJob(bad), `commitForJob(${JSON.stringify(bad)})`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.test.mjs: ok");
