// Constance auto-land affectedFromSuite coverage: the normalizer is not
// exported, so each case drives it through runLanding() with fake deps and
// reads the verdict back through landDecision's status/reason. The scratch
// "repo" has two .test.mjs files and the job's changedPaths names both, so
// affectedTests() returns exactly ["bin/a.test.mjs", "bin/b.test.mjs"] and
// runSuite is always called with that pair.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-autolandrun-affected-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const { runLanding } = await import("./constance-autolandrun.mjs");

const AFFECTED = ["bin/a.test.mjs", "bin/b.test.mjs"];

// A scratch repo whose two test files are both "changed", so both are the
// affected set for every case below.
const repo = path.join(root, "repo");
fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
for (const t of AFFECTED) fs.writeFileSync(path.join(repo, t), "// fake test\n");

const job = {
  dir: repo,
  worktree: repo,
  branch: "constance/job-x",
  guardChecked: true,
  diffInsideFiles: true,
  changedPaths: [...AFFECTED],
};

// Deps factory: runSuite returns the given result and records the test list
// it was handed; the merge path always succeeds so a "land" verdict is only
// ever produced by the affected-tests gate.
function makeDeps(result) {
  const seen = { tests: null, calls: { runSuite: 0, withMergeLock: 0, selfMergeBranch: 0 } };
  const deps = {
    settings: {},
    runSuite: async (dir, tests) => {
      seen.calls.runSuite++;
      seen.tests = tests;
      return result;
    },
    withMergeLock: (fn) => { seen.calls.withMergeLock++; return fn(); },
    selfMergeBranch: () => { seen.calls.selfMergeBranch++; return { ok: true, commit: "merge-sha" }; },
    rebase: () => ({ ok: true, moved: false }),
  };
  return { deps, seen };
}

// The real runSuite shape { ok, failed: [commands], output }: a green run
// over the two affected tests counts as ran=2 passed=2 and lands.
{
  const { deps, seen } = makeDeps({ ok: true, failed: [], output: "all good\n" });
  const r = await runLanding(job, deps);
  assert.equal(r.status, "merged", "a green runSuite result lands");
  assert.equal(r.landed, true);
  assert.deepEqual(seen.tests, AFFECTED, "runSuite saw both affected tests");
  // merged is only reachable when affectedFromSuite reported ran === passed
  // and no failures; with the two-test list that means ran=2 passed=2.
}

// The same shape but red: the failed command embeds the test path, so the
// refusal names bin/b.test.mjs and nothing reaches the merge lock.
{
  const { deps, seen } = makeDeps({
    ok: false,
    failed: ["node bin/b.test.mjs"],
    output: "assert boom\nlast line\n",
  });
  const r = await runLanding(job, deps);
  assert.equal(r.status, "refused");
  assert.equal(r.landed, false);
  assert.ok(r.reason.includes("bin/b.test.mjs"), "reason names the failing test");
  assert.ok(r.log.includes("assert boom"), "log keeps the suite tail");
  assert.equal(seen.calls.withMergeLock, 0, "a refused landing never takes the lock");
  assert.equal(seen.calls.selfMergeBranch, 0, "nothing merges");
}

// The { ran, passed } shape still works: ran=3 passed=3 with no failed list
// lands.
{
  const { deps } = makeDeps({ ran: 3, passed: 3 });
  const r = await runLanding(job, deps);
  assert.equal(r.status, "merged", "a {ran,passed} result still lands");
  assert.equal(r.landed, true);
}

// An empty result — ran 0 — means no affected tests ran, and the refusal
// says exactly that.
{
  const { deps } = makeDeps({ ran: 0, passed: 0, failed: [] });
  const r = await runLanding(job, deps);
  assert.equal(r.status, "refused");
  assert.equal(r.landed, false);
  assert.ok(r.reason.includes("no affected tests ran"), `reason was: ${r.reason}`);
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-autolandrun.affected: tests passed");
