// Constance auto-land through the real runSelfMerge(id) in
// constance-landing.mjs, on fake git repos and worktrees under a mktemp
// root. settings.json constanceAutoLand:true lands a clean finished copy
// through runLanding — only the .test.mjs files its diff can reach run (a
// second test that always exits 1 is never run), the merge is one --no-ff
// commit and the job ends "merged". constanceAutoLand:false keeps the old
// whole-suite selfMerge() path: every test command runs, so the failing
// unrelated test stops the landing and the job waits for review. Auto-land
// also refuses when the diff reaches no test, and a diff outside the job's
// file list never lands at all. HOME/XDG_STATE_HOME point inside the
// throwaway before constance-landing.mjs is imported, so the store,
// settings.json and merge lock all live there — never the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Scratch root: /var/tmp first, /tmp as fallback; everything is removed at the end.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-landing-autoland-")); break; } catch {}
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
  const { runSelfMerge, reviewsFile } = await import("./constance-landing.mjs");
  const { affectedTests } = await import("./constance-affected.mjs");

  // Her state layout: <state>/omarchy/agent-usage-tabs/{settings.json,
  // constance/jobs.json, constance/log.jsonl, constance/reviews.json}.
  const appDir = path.join(state, "omarchy", "agent-usage-tabs");
  const constanceDir = path.join(appDir, "constance");
  fs.mkdirSync(constanceDir, { recursive: true });
  const jobsFile = path.join(constanceDir, "jobs.json");
  const settingsFile = path.join(appDir, "settings.json");
  const logFile = path.join(constanceDir, "log.jsonl");
  const writeSettings = (s) => fs.writeFileSync(settingsFile, JSON.stringify(s));
  const writeJobs = (jobs) => fs.writeFileSync(jobsFile, JSON.stringify({ goal: null, jobs, next: 900, guards: {} }));
  const jobOf = (id) => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.find((j) => j.id === id);
  const logFor = (id) => {
    try {
      return fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean)
        .map((l) => JSON.parse(l)).filter((l) => l.job === id);
    } catch { return []; }
  };

  const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();

  // Two fake tests. ok.test.mjs imports src/foo.mjs, so a change to foo.mjs
  // makes it the ONLY affected test; it drops a marker in the worktree and
  // passes. bad.test.mjs mentions nothing the jobs touch and always fails —
  // under auto-land it must never run, under the whole-suite path it must.
  const OK_TEST = `import assert from "node:assert/strict";
import fs from "node:fs";
import "../src/foo.mjs";
fs.writeFileSync("ok-ran.marker", "1");
assert.ok(true);
`;
  const BAD_TEST = `import fs from "node:fs";
fs.writeFileSync("bad-ran.marker", "1");
throw new Error("unrelated test that must never run under auto-land");
`;

  function makeRepo(name, { rules = false } = {}) {
    const repo = path.join(root, name);
    fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "constance-test@example.invalid");
    git(repo, "config", "user.name", "constance-test");
    fs.writeFileSync(path.join(repo, "bin", "ok.test.mjs"), OK_TEST);
    fs.writeFileSync(path.join(repo, "bin", "bad.test.mjs"), BAD_TEST);
    fs.writeFileSync(path.join(repo, "src", "foo.mjs"), "export const answer = 42;\n");
    fs.writeFileSync(path.join(repo, "notes.txt"), "v1\n");
    if (rules) {
      // The self-merge path's test commands come from the main checkout's
      // .constance/rules.md (testCommands in constance-selfmerge.mjs).
      fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
      fs.writeFileSync(path.join(repo, ".constance", "rules.md"),
        "test: node bin/ok.test.mjs\ntest: node bin/bad.test.mjs\n");
    }
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
    return repo;
  }

  // A finished copy's worktree on constance/job-<id>; fn(wt) makes its commit.
  function makeCopy(repo, id, fn) {
    const wt = path.join(root, `wt-${id}`);
    const branch = `constance/job-${id}`;
    git(repo, "worktree", "add", "-q", "-b", branch, wt, "HEAD");
    if (fn) fn(wt);
    return { worktree: wt, branch, tip: git(wt, "rev-parse", "HEAD") };
  }
  const commitIn = (wt, rel, text, msg) => {
    fs.writeFileSync(path.join(wt, rel), text);
    git(wt, "add", rel); git(wt, "commit", "-qm", msg);
  };

  // The job record the way maybeSelfMerge/the selfmerge process leave it:
  // finished, guard clean, flagged selfMerging while runSelfMerge runs.
  function copyJob(id, repo, c, files) {
    return { id, agent: "devin", worker: `devin-${id}`, copy: true, goal: null,
      dir: repo, worktree: c.worktree, branch: c.branch, files,
      task: `job ${id}`, status: "finished", summary: `job ${id} done`,
      commit: c.tip, startedAt: Date.now() - 120e3, finishedAt: Date.now() - 90e3,
      log: path.join(root, `job-${id}.log`),
      guardChecked: true, selfMerging: true, selfMergeAt: Date.now() };
  }

  // 1. constanceAutoLand:true — the clean copy lands through runLanding: the
  // diff's blast radius is exactly bin/ok.test.mjs (bin/bad.test.mjs exits 1
  // and is never reached), one --no-ff merge commit, status "merged".
  {
    writeSettings({ constanceAutoLand: true });
    const repo = makeRepo("autoland");
    const c = makeCopy(repo, 701, (wt) => commitIn(wt, "src/foo.mjs", "export const answer = 43;\n", "job 701 work"));
    writeJobs([copyJob(701, repo, c, ["src/foo.mjs"])]);
    assert.deepEqual(affectedTests(repo, ["src/foo.mjs"]).tests, ["bin/ok.test.mjs"],
      "the foo.mjs diff reaches only the passing test");
    const baseSha = git(repo, "rev-parse", "HEAD");
    await runSelfMerge(701);
    const job = jobOf(701);
    assert.equal(job.status, "merged", JSON.stringify(job));
    assert.equal(job.worktree, "");
    assert.ok(job.mergeCommit, "mergeCommit recorded");
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(fs.existsSync(c.worktree), false, "worktree dropped");
    assert.equal(git(repo, "rev-parse", "HEAD"), job.mergeCommit);
    assert.equal(git(repo, "log", "-1", "--format=%P").split(" ").length, 2, "a real merge commit, not a fast-forward");
    assert.match(git(repo, "log", "-1", "--format=%s"), /^Merge branch 'constance\/job-701'/);
    assert.equal(git(repo, "rev-list", "--merges", "--count", `${baseSha}..HEAD`), "1", "exactly one merge commit");
    assert.equal(fs.readFileSync(path.join(repo, "src/foo.mjs"), "utf8").trim(), "export const answer = 43;", "the copy's change landed");
    const pend = JSON.parse(fs.readFileSync(reviewsFile(), "utf8")).pending;
    assert.ok(pend.some((p) => p.job === 701 && p.branch === c.branch), "pending review recorded");
    assert.ok(logFor(701).some((l) => l.kind === "merge" && /self-merged/.test(l.text || "")), "the merge is logged");
    assert.equal(git(repo, "branch", "--list", c.branch).trim(), "", "the merged branch is deleted");
  }

  // 2. constanceAutoLand:false — the old whole-suite selfMerge() path runs
  // every test command, so the unrelated failing test stops the landing and
  // the job stays finished for the normal review.
  {
    writeSettings({ constanceAutoLand: false });
    const repo = makeRepo("selfmerge", { rules: true });
    const c = makeCopy(repo, 702, (wt) => commitIn(wt, "src/foo.mjs", "export const answer = 43;\n", "job 702 work"));
    writeJobs([copyJob(702, repo, c, ["src/foo.mjs"])]);
    const baseSha = git(repo, "rev-parse", "HEAD");
    await runSelfMerge(702);
    const job = jobOf(702);
    assert.equal(job.status, "finished", JSON.stringify(job));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.equal(fs.readFileSync(path.join(repo, "src/foo.mjs"), "utf8").trim(), "export const answer = 42;", "the copy's change did not land");
    assert.ok(fs.existsSync(path.join(c.worktree, "ok-ran.marker")), "the passing test ran");
    assert.ok(fs.existsSync(path.join(c.worktree, "bad-ran.marker")), "the failing test ran too — the whole suite, not affected-only");
    assert.ok(logFor(702).some((l) => /full test suite failed/.test(l.text || "")), "the suite failure is logged");
  }

  // 3. constanceAutoLand:true but the diff reaches no test — refused before
  // any merge, the job stays finished for review.
  {
    writeSettings({ constanceAutoLand: true });
    const repo = makeRepo("noaffected");
    const c = makeCopy(repo, 703, (wt) => commitIn(wt, "notes.txt", "v2\n", "job 703 work"));
    writeJobs([copyJob(703, repo, c, ["notes.txt"])]);
    const baseSha = git(repo, "rev-parse", "HEAD");
    await runSelfMerge(703);
    const job = jobOf(703);
    assert.equal(job.status, "finished", JSON.stringify(job));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.ok(logFor(703).some((l) => /tests failed|no affected tests ran/.test(l.text || "")), "the refusal reason is logged");
    assert.ok(fs.existsSync(c.worktree), "the worktree is kept for review");
  }

  // 4. constanceAutoLand:true but the branch diff reaches outside the job's
  // file list — runSelfMerge refuses before any landing step runs.
  {
    writeSettings({ constanceAutoLand: true });
    const repo = makeRepo("outsidediff");
    const c = makeCopy(repo, 704, (wt) => commitIn(wt, "outside.txt", "not mine\n", "job 704 work"));
    writeJobs([copyJob(704, repo, c, ["src/foo.mjs"])]);
    const baseSha = git(repo, "rev-parse", "HEAD");
    await runSelfMerge(704);
    const job = jobOf(704);
    assert.equal(job.status, "finished", JSON.stringify(job));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.ok(!logFor(704).some((l) => l.kind === "merge"), "no merge was attempted or logged");
    assert.ok(fs.existsSync(c.worktree), "the worktree is kept for review");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.autoland.test.mjs: ok");
