// The auto-land fallback in landCopy's runSuite callback (constance-landing.mjs,
// job 757): when a copy's diff reaches no .test.mjs, the project's own checks
// (testCommands(j.dir) from constance-selfmerge.mjs) decide instead.
//  a) a .txt-only diff in a repo whose rules.md says `test: true` lands (merged);
//  b) a repo with no checks at all returns {ran:0} -> landDecision refuses,
//     the job stays finished and the refusal is logged;
//  c) rules.md `test: false` fails -> the job stays finished, nothing merged.
// Everything lives under a mktemp root in /var/tmp (fake HOME/XDG_STATE_HOME
// set before the import), removed at the end.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "land-")); break; } catch {}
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
  const { runSelfMerge } = await import("./constance-landing.mjs");
  const { testCommands } = await import("./constance-selfmerge.mjs");
  const { affectedTests } = await import("./constance-affected.mjs");

  const appDir = path.join(state, "omarchy", "agent-usage-tabs");
  const constanceDir = path.join(appDir, "constance");
  fs.mkdirSync(constanceDir, { recursive: true });
  const jobsFile = path.join(constanceDir, "jobs.json");
  const logFile = path.join(constanceDir, "log.jsonl");
  fs.writeFileSync(path.join(appDir, "settings.json"), JSON.stringify({ constanceAutoLand: true }));
  const writeJobs = (jobs) => fs.writeFileSync(jobsFile, JSON.stringify({ goal: null, jobs, next: 900, guards: {} }));
  const jobOf = (id) => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.find((j) => j.id === id);
  const logFor = (id) => {
    try {
      return fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean)
        .map((l) => JSON.parse(l)).filter((l) => l.job === id);
    } catch { return []; }
  };
  const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();

  // A repo with only notes.txt (no bin/*.test.mjs, no package.json), plus an
  // optional committed .constance/rules.md.
  function makeRepo(name, rules) {
    const repo = path.join(root, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "constance-test@example.invalid");
    git(repo, "config", "user.name", "constance-test");
    fs.writeFileSync(path.join(repo, "notes.txt"), "v1\n");
    if (rules) {
      fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
      fs.writeFileSync(path.join(repo, ".constance", "rules.md"), rules);
    }
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
    return repo;
  }
  function makeCopy(repo, id) {
    const wt = path.join(root, `wt-${id}`);
    const branch = `constance/job-${id}`;
    git(repo, "worktree", "add", "-q", "-b", branch, wt, "HEAD");
    fs.writeFileSync(path.join(wt, "notes.txt"), "v2\n");
    git(wt, "add", "notes.txt"); git(wt, "commit", "-qm", `job ${id} work`);
    return { worktree: wt, branch, tip: git(wt, "rev-parse", "HEAD") };
  }
  function copyJob(id, repo, c) {
    return { id, agent: "devin", worker: `devin-${id}`, copy: true, goal: null,
      dir: repo, worktree: c.worktree, branch: c.branch, files: ["notes.txt"],
      task: `job ${id}`, status: "finished", summary: `job ${id} done`,
      commit: c.tip, startedAt: Date.now() - 120e3, finishedAt: Date.now() - 90e3,
      log: path.join(root, `job-${id}.log`),
      guardChecked: true, selfMerging: true, selfMergeAt: Date.now() };
  }
  async function land(id, rules) {
    const repo = makeRepo(`repo-${id}`, rules);
    const c = makeCopy(repo, id);
    writeJobs([copyJob(id, repo, c)]);
    assert.deepEqual(affectedTests(repo, ["notes.txt"]).tests, [], "a .txt diff reaches no .test.mjs");
    const baseSha = git(repo, "rev-parse", "HEAD");
    await runSelfMerge(id);
    return { repo, c, baseSha, job: jobOf(id), log: logFor(id) };
  }

  // a) rules.md `test: true` -> the fallback runs it, it passes, the copy lands.
  {
    const { repo, c, baseSha, job, log } = await land(761, "test: true\n");
    assert.deepEqual(testCommands(repo).map((x) => x.cmd), ["true"]);
    assert.equal(job.status, "merged", JSON.stringify({ job, log }));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.ok(job.mergeCommit, "mergeCommit recorded");
    assert.notEqual(git(repo, "rev-parse", "HEAD"), baseSha, "the repo moved");
    assert.equal(git(repo, "log", "-1", "--format=%P").split(" ").length, 2, "a --no-ff merge commit");
    assert.equal(fs.readFileSync(path.join(repo, "notes.txt"), "utf8"), "v2\n", "the copy's change landed");
    assert.equal(fs.existsSync(c.worktree), false, "worktree dropped");
  }

  // b) no checks at all -> {ran:0,...} -> "no affected tests ran", not merged.
  {
    const { repo, c, baseSha, job, log } = await land(762, null);
    assert.deepEqual(testCommands(repo), [], "the repo has no checks");
    assert.equal(job.status, "finished", JSON.stringify({ job, log }));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.equal(fs.readFileSync(path.join(repo, "notes.txt"), "utf8"), "v1\n");
    assert.ok(log.some((l) => /no affected tests ran/.test(l.text || "")), `refusal logged: ${JSON.stringify(log)}`);
    assert.ok(!log.some((l) => l.kind === "merge"), "no merge logged");
    assert.ok(fs.existsSync(c.worktree), "worktree kept for review");
  }

  // c) rules.md `test: false` -> the check fails, the copy waits for review.
  {
    const { repo, c, baseSha, job, log } = await land(763, "test: false\n");
    assert.deepEqual(testCommands(repo).map((x) => x.cmd), ["false"]);
    assert.equal(job.status, "finished", JSON.stringify({ job, log }));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.equal(fs.readFileSync(path.join(repo, "notes.txt"), "utf8"), "v1\n");
    assert.ok(log.some((l) => /affected tests failed: false/.test(l.text || "")), `failure logged: ${JSON.stringify(log)}`);
    assert.ok(!log.some((l) => l.kind === "merge"), "no merge logged");
    assert.ok(fs.existsSync(c.worktree), "worktree kept for review");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.fallback.test.mjs: ok");
