// landCopy's runSuite dep (constance-landing.mjs) only runs affected test
// paths matching /^[A-Za-z0-9_./-]+\.test\.mjs$/ that don't start with '-'
// or contain '..': anything else is skipped and named in the dep's output
// ("skipped unsafe test path(s): ..."), and an all-unsafe list returns
// { ran: 0 } so landDecision refuses the landing.
//
// landCopy is private, so this reaches its runSuite dep end-to-end through
// runSelfMerge(id) on fake git repos under a mktemp root (same shape as
// constance-landing.autoland.test.mjs / .fallback.test.mjs). A copy that
// adds package.json hits affectedTests' global trigger, so EVERY *.test.mjs
// in the worktree — including unsafe filenames — is handed to the dep.
//
// Unsafe names arrive as real filenames: "a;touch x.test.mjs" (';' and a
// space), "-x.test.mjs" (leading '-') and "x..y.test.mjs" (contains '..').
// A literal "../x.test.mjs" can never be a repo-relative path — affectedTests
// only reports paths inside the worktree — so the '..' rule is covered by a
// name with '..' embedded.
//
// HOME/XDG_STATE_HOME point inside the throwaway before the import; the
// temp dir is removed at the end. No agent is ever launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-landing-unsafe-")); break; } catch {}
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

  // Unsafe test files. Each one fails loudly or leaves a marker if the suite
  // ever really runs it; "a;touch x.test.mjs" is the interesting one: unsanitized
  // it becomes `sh -c "node a;touch x.test.mjs"`, where the trailing touch
  // exits 0 — so its tell is a stray x.test.mjs file in the worktree, not a
  // failure. "-x.test.mjs" makes node itself exit nonzero; "x..y.test.mjs"
  // would execute and throw.
  const UNSAFE = {
    "a;touch x.test.mjs": 'import fs from "node:fs";\nfs.writeFileSync("semi-ran.marker", "1");\nthrow new Error("UNSAFE semi ran");\n',
    "-x.test.mjs": 'import fs from "node:fs";\nfs.writeFileSync("dash-ran.marker", "1");\nthrow new Error("UNSAFE dash ran");\n',
    "x..y.test.mjs": 'import fs from "node:fs";\nfs.writeFileSync("dotdot-ran.marker", "1");\nthrow new Error("UNSAFE dotdot ran");\n',
  };
  const OK_PASS = 'import fs from "node:fs";\nfs.writeFileSync("ok-ran.marker", "1");\n';
  const OK_FAIL = 'import fs from "node:fs";\nfs.writeFileSync("ok-ran.marker", "1");\nthrow new Error("safe test fails on purpose");\n';

  function makeRepo(name, files) {
    const repo = path.join(root, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "constance-test@example.invalid");
    git(repo, "config", "user.name", "constance-test");
    for (const [rel, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(repo, rel), text);
    }
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
    return repo;
  }

  // A finished copy worktree on constance/job-<id> whose one commit adds
  // package.json — the global trigger that makes every .test.mjs affected.
  function makeCopy(repo, id) {
    const wt = path.join(root, `wt-${id}`);
    const branch = `constance/job-${id}`;
    git(repo, "worktree", "add", "-q", "-b", branch, wt, "HEAD");
    fs.writeFileSync(path.join(wt, "package.json"), '{"name":"unsafe-fixture","private":true}\n');
    git(wt, "add", "package.json"); git(wt, "commit", "-qm", `job ${id} work`);
    return { worktree: wt, branch, tip: git(wt, "rev-parse", "HEAD") };
  }
  const copyJob = (id, repo, c) => ({
    id, agent: "devin", worker: `devin-${id}`, copy: true, goal: null,
    dir: repo, worktree: c.worktree, branch: c.branch, files: ["package.json"],
    task: `job ${id}`, status: "finished", summary: `job ${id} done`,
    commit: c.tip, startedAt: Date.now() - 120e3, finishedAt: Date.now() - 90e3,
    log: path.join(root, `job-${id}.log`),
    guardChecked: true, selfMerging: true, selfMergeAt: Date.now(),
  });

  // 1. Mixed list, safe test passes: the unsafe names are skipped, the safe
  // test runs and passes, and the copy lands. If any unsafe path had run,
  // its `node <path>` command would have failed the suite (the ';' one
  // aside — covered by scenario 2's stray-file check) and nothing would merge.
  {
    const repo = makeRepo("unsafe-mixed", { "ok.test.mjs": OK_PASS, ...UNSAFE });
    const c = makeCopy(repo, 811);
    writeJobs([copyJob(811, repo, c)]);
    const tests = affectedTests(c.worktree, ["package.json"]).tests;
    for (const bad of Object.keys(UNSAFE)) assert.ok(tests.includes(bad), `${bad} reached the affected list`);
    assert.ok(tests.includes("ok.test.mjs"));
    const baseSha = git(repo, "rev-parse", "HEAD");

    await runSelfMerge(811);

    const job = jobOf(811);
    assert.equal(job.status, "merged", JSON.stringify({ job, log: logFor(811) }));
    assert.ok(job.mergeCommit, "mergeCommit recorded");
    assert.equal(git(repo, "rev-parse", "HEAD"), job.mergeCommit);
    assert.notEqual(git(repo, "rev-parse", "HEAD"), baseSha, "the repo moved");
    assert.equal(fs.existsSync(c.worktree), false, "worktree dropped after merge");
  }

  // 2. Mixed list, safe test fails on purpose: the landing is refused, the
  // worktree is kept, and the markers prove what ran — ok-ran.marker yes,
  // every unsafe side effect no. The logged refusal names exactly the one
  // command that ran.
  {
    const repo = makeRepo("unsafe-fail", { "ok.test.mjs": OK_FAIL, ...UNSAFE });
    const c = makeCopy(repo, 812);
    writeJobs([copyJob(812, repo, c)]);
    const baseSha = git(repo, "rev-parse", "HEAD");

    await runSelfMerge(812);

    const job = jobOf(812);
    assert.equal(job.status, "finished", JSON.stringify({ job, log: logFor(812) }));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.ok(fs.existsSync(c.worktree), "worktree kept for review");
    assert.ok(fs.existsSync(path.join(c.worktree, "ok-ran.marker")), "the safe test ran");
    for (const marker of ["semi-ran.marker", "dash-ran.marker", "dotdot-ran.marker", "x.test.mjs"]) {
      assert.equal(fs.existsSync(path.join(c.worktree, marker)), false, `${marker} means an unsafe path ran`);
    }
    const notes = logFor(812).map((l) => l.text || "").join("\n");
    assert.match(notes, /affected tests failed: node ok\.test\.mjs(?=\n|$)/,
      `the refusal names only the safe command: ${notes}`);
    assert.doesNotMatch(notes, /affected tests failed:[^\n]*(-x\.test\.mjs|x\.\.y\.test\.mjs|a;touch)/,
      "no unsafe path appears among the failed commands");
  }

  // 3. All-unsafe list: every affected path is skipped, the dep reports
  // ran 0 and landDecision refuses with "no affected tests ran".
  {
    const repo = makeRepo("unsafe-only", { ...UNSAFE });
    const c = makeCopy(repo, 813);
    writeJobs([copyJob(813, repo, c)]);
    const tests = affectedTests(c.worktree, ["package.json"]).tests;
    assert.deepEqual([...tests].sort(), Object.keys(UNSAFE).sort(), "only unsafe tests are affected");
    const baseSha = git(repo, "rev-parse", "HEAD");

    await runSelfMerge(813);

    const job = jobOf(813);
    assert.equal(job.status, "finished", JSON.stringify({ job, log: logFor(813) }));
    assert.equal(job.selfMerging, undefined, "selfMerging cleared");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseSha, "nothing merged");
    assert.ok(fs.existsSync(c.worktree), "worktree kept for review");
    for (const marker of ["semi-ran.marker", "dash-ran.marker", "dotdot-ran.marker", "x.test.mjs"]) {
      assert.equal(fs.existsSync(path.join(c.worktree, marker)), false, `${marker} means an unsafe path ran`);
    }
    const notes = logFor(813).map((l) => l.text || "").join("\n");
    assert.match(notes, /no affected tests ran/, `the ran-0 refusal is logged: ${notes}`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.unsafe.test.mjs: ok");
