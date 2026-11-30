// Constance auto-land executor tests: runLanding() gates on the affected
// tests outside the merge lock, rebases + merges inside it, retests once and
// merges once when the rebase moved the branch, and reports conflict /
// skipped / refused honestly. runFullSuiteDue() fires every 10 landings and
// blames a red suite on one merge. All repos and state dirs are mkdtemp
// throwaways under /var/tmp — never the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.CONSTANCE_LAND_RETRY_MS = "0"; // no real back-off waits in these tests

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-autolandrun-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const { runLanding, runFullSuiteDue, LAND_ROUNDS, backoffMs } = await import("./constance-autolandrun.mjs");

// A scratch "repo" with one test file; changing that test makes it the only
// affected test, so the injected runSuite sees exactly ["bin/foo.test.mjs"].
function makeRepo(name) {
  const repo = path.join(root, name);
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.writeFileSync(path.join(repo, "bin", "foo.test.mjs"), "// fake test\n");
  fs.writeFileSync(path.join(repo, "bin", "foo.mjs"), "// fake source\n");
  return repo;
}
const jobFor = (repo) => ({
  dir: repo,
  worktree: repo,
  branch: "constance/job-1",
  guardChecked: true,
  diffInsideFiles: true,
  changedPaths: ["bin/foo.test.mjs"],
});

// Deps factory: every side effect is counted, runSuite records whether it
// ever ran while the merge lock was held, and each step's result is set per
// test through the returned `out` object.
function makeDeps(over = {}) {
  const out = {
    runSuiteResults: [{ ran: 1, passed: 1, failed: [] }],
    rebaseResult: { ok: true, moved: false },
    mergeResult: { ok: true, commit: "merge-sha-1" },
    calls: { runSuite: 0, withMergeLock: 0, rebase: 0, selfMergeBranch: 0 },
    runSuiteInLock: false,
  };
  let inLock = false;
  const deps = {
    settings: {},
    runSuite: async (dir, tests) => {
      out.calls.runSuite++;
      if (inLock) out.runSuiteInLock = true;
      assert.deepEqual(tests, ["bin/foo.test.mjs"], "the affected list reaches runSuite");
      return out.runSuiteResults[Math.min(out.calls.runSuite - 1, out.runSuiteResults.length - 1)];
    },
    withMergeLock: (fn) => {
      out.calls.withMergeLock++;
      inLock = true;
      try { return fn(); } finally { inLock = false; }
    },
    rebase: () => {
      out.calls.rebase++;
      return typeof out.rebaseResult === "function" ? out.rebaseResult() : out.rebaseResult;
    },
    selfMergeBranch: () => { out.calls.selfMergeBranch++; return out.mergeResult; },
  };
  return { deps, out };
}

// Green affected tests: rebase did not move, one lock hold, merged.
{
  const repo = makeRepo("green");
  const { deps, out } = makeDeps();
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
  assert.equal(r.landed, true);
  assert.equal(r.commit, "merge-sha-1");
  assert.equal(r.retried, false);
  assert.deepEqual(out.calls, { runSuite: 1, withMergeLock: 1, rebase: 1, selfMergeBranch: 1 });
  assert.equal(out.runSuiteInLock, false, "runSuite never runs inside the merge lock");
}

// Red affected tests: refused before any lock, and the failing test is named
// in both the reason and the log.
{
  const repo = makeRepo("red");
  const { deps, out } = makeDeps();
  out.runSuiteResults = [{ ran: 1, passed: 0, failed: [{ test: "bin/foo.test.mjs", tail: "assert boom\nline2" }] }];
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "refused");
  assert.equal(r.landed, false);
  assert.ok(r.reason.includes("bin/foo.test.mjs"), "reason names the failing test");
  assert.ok(r.log.includes("bin/foo.test.mjs") && r.log.includes("assert boom"), "log names test and tail");
  assert.equal(out.calls.withMergeLock, 0, "a refused landing never takes the lock");
  assert.equal(out.calls.selfMergeBranch, 0, "nothing merges");
}

// Rebase moved the branch once: one retest outside the lock, then exactly
// one merge inside a second lock hold whose rebase no longer moves.
{
  const repo = makeRepo("moved");
  const { deps, out } = makeDeps();
  out.rebaseResult = () => (out.calls.rebase <= 1 ? { ok: true, moved: true } : { ok: true, moved: false });
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
  assert.equal(r.retried, true);
  assert.equal(out.calls.runSuite, 2, "the affected tests ran once before and once after the move");
  assert.equal(out.calls.withMergeLock, 2, "two lock holds: rebase, then merge");
  assert.equal(out.calls.selfMergeBranch, 1, "exactly one merge");
  assert.equal(out.runSuiteInLock, false);
}

// The branch moves on the first two rebases: the landing keeps retesting and
// still merges on the third hold.
{
  const repo = makeRepo("moved-twice");
  const { deps, out } = makeDeps();
  out.rebaseResult = () => (out.calls.rebase <= 2 ? { ok: true, moved: true } : { ok: true, moved: false });
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
  assert.equal(r.retried, true);
  assert.equal(out.calls.runSuite, 3, "one test run before the landing and one after each move");
  assert.equal(out.calls.withMergeLock, 3, "three lock holds: two moved rebases, then the merge");
  assert.equal(out.calls.selfMergeBranch, 1, "exactly one merge");
  assert.equal(out.runSuiteInLock, false);
}

// The branch moves on every rebase: refused as "kept moving", never merged.
{
  const repo = makeRepo("moved-always");
  const { deps, out } = makeDeps();
  out.rebaseResult = { ok: true, moved: true };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "refused");
  assert.equal(r.landed, false);
  assert.ok(r.reason.includes("kept moving"), "reason names the endless rebase");
  assert.equal(out.calls.selfMergeBranch, 0, "nothing merges");
  assert.equal(out.runSuiteInLock, false, "runSuite never runs inside the merge lock");
  assert.equal(r.attempts, LAND_ROUNDS + 1, "every allowed round was tried");
}

// Many copies at once: the branch moves on the first four rebases. Each move
// waits a random back-off, retests, and the landing still merges (no review).
{
  const repo = makeRepo("moved-crowd");
  const { deps, out } = makeDeps();
  const waits = [];
  deps.sleep = async (ms) => { waits.push(ms); };
  deps.backoffMs = () => 321;
  out.rebaseResult = () => (out.calls.rebase <= 4 ? { ok: true, moved: true } : { ok: true, moved: false });
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
  assert.equal(out.calls.runSuite, 5, "retested after every moved rebase");
  assert.equal(out.calls.selfMergeBranch, 1, "exactly one merge");
  assert.deepEqual(waits, [321, 321, 321], "a back-off before each retry round after the first move");
  assert.equal(out.runSuiteInLock, false);
}

// The back-off is random inside [200, cap] and 0 turns it off.
{
  assert.equal(backoffMs({ CONSTANCE_LAND_RETRY_MS: "0" }), 0);
  assert.equal(backoffMs({}, () => 0), 200);
  assert.equal(backoffMs({}, () => 1), 1500);
  assert.equal(backoffMs({ CONSTANCE_LAND_RETRY_MS: "900" }, () => 0.5), 550);
  assert.equal(backoffMs({ CONSTANCE_LAND_RETRY_MS: "junk" }, () => 0), 200);
}

// Merge conflict and rebase conflict both surface as status "conflict".
{
  const repo = makeRepo("conflict-merge");
  const { deps, out } = makeDeps();
  out.mergeResult = { ok: false, conflict: true, output: "CONFLICT in foo.mjs" };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "conflict");
  assert.ok(r.reason.includes("CONFLICT"), "the conflict output is the reason");

  const repo2 = makeRepo("conflict-rebase");
  const { deps: deps2, out: out2 } = makeDeps();
  out2.rebaseResult = { ok: false, conflict: true, output: "rebase hit a conflict" };
  const r2 = await runLanding(jobFor(repo2), deps2);
  assert.equal(r2.status, "conflict");
  assert.equal(out2.calls.selfMergeBranch, 0, "a rebase conflict never reaches the merge");
}

// constanceAutoLand: false skips everything before any dep is consulted.
{
  const repo = makeRepo("off");
  const { deps, out } = makeDeps();
  deps.settings = { constanceAutoLand: false };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "skipped");
  assert.equal(r.landed, false);
  assert.deepEqual(out.calls, { runSuite: 0, withMergeLock: 0, rebase: 0, selfMergeBranch: 0 }, "no dep ran");
}

// runFullSuiteDue: not due -> null and no suite runner is touched.
{
  const stateDir = path.join(root, "suite-notdue");
  let ran = 0;
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 3,
    runFullSuite: async () => { ran++; return { ok: true }; },
  });
  assert.equal(r, null);
  assert.equal(ran, 0, "under 10 landings the suite never runs");
}

// runFullSuiteDue: due + green suite -> ok.
{
  const stateDir = path.join(root, "suite-green");
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 10,
    runFullSuite: async () => ({ ok: true, failing: null, tail: "" }),
  });
  assert.deepEqual(r, { ok: true });
}

// runFullSuiteDue: due + red suite -> the bisect names the culprit merge;
// the result carries its revert sha, the job id to flag, and a log naming
// both plus the failing test.
{
  const stateDir = path.join(root, "suite-red");
  const landings = [
    { jobId: "job-1", mergeCommit: "sha-1" },
    { jobId: "job-2", mergeCommit: "sha-2" },
    { jobId: "job-3", mergeCommit: "sha-3" },
  ];
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 10,
    runFullSuite: async () => ({ ok: false, failing: "bin/bad.test.mjs", tail: "boom tail" }),
    landings,
    runTests: async (upto) => (upto < 1
      ? { ok: true, failing: null, tail: "ok" }
      : { ok: false, failing: "bin/bad.test.mjs", tail: "boom tail" }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.revert, "sha-2", "revert the culprit merge, not the newest");
  assert.equal(r.flag, "job-2", "flag the culprit job");
  assert.ok(r.log.includes("job-2") && r.log.includes("bin/bad.test.mjs"), "log names job and test");
  assert.ok(r.log.includes("boom tail"), "log keeps the suite tail");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-autolandrun: tests passed");
