// constance-culprit: bisect over landings to name the merge that broke the
// suite. Fake runTestsAt: a scripted map of commit -> failing test names; the
// base is the commit before the first landing ("<first>~1").
import assert from "node:assert/strict";
import { findCulprit, logLine } from "./constance-culprit.mjs";

const landings = [
  { jobId: 11, mergeCommit: "aaa111" },
  { jobId: 22, mergeCommit: "bbb222" },
  { jobId: 33, mergeCommit: "ccc333" },
  { jobId: 44, mergeCommit: "ddd444" },
];
const failingTests = [{ test: "bin/foo.test.mjs", tail: "line1\nline2\nline3\nline4" }];

// Runner factory: `brokenAt` is the landing index (0-based) whose merge first
// fails; -1 means nothing fails, "base" means the base itself fails.
function runner(brokenAt, calls = []) {
  return (commit, tests) => {
    calls.push(commit);
    assert.ok(tests.every((t) => t.test), "only failing tests are passed through");
    const fail = commit === "aaa111~1" ? brokenAt === "base"
      : brokenAt >= 0 && landings.findIndex((l) => l.mergeCommit === commit) >= brokenAt;
    return { passed: !fail, failed: fail ? [{ test: "bin/foo.test.mjs", tail: "boom\nassert failed\n  at x" }] : [] };
  };
}

// Culprit at landing index 2 of 4: bisect must land exactly on ccc333.
{
  const calls = [];
  const r = findCulprit({ landings, failingTests, runTestsAt: runner(2, calls) });
  assert.deepEqual(r.culprit, { jobId: 33, mergeCommit: "ccc333" });
  assert.deepEqual(r.revert, ["git", "revert", "-m", "1", "ccc333"]);
  assert.equal(r.flag.jobId, 33);
  assert.equal(r.flag.test, "bin/foo.test.mjs");
  assert.match(r.flag.reason, /first landing/);
  // Bisect, not linear: base + ~log2(4) probes, far fewer than 4+base.
  assert.ok(calls.length <= 5, `expected a bisect, got ${calls.length} runs: ${calls}`);
  assert.ok(calls[0] === "aaa111~1", "the base is probed first");
  const line = logLine(r);
  assert.match(line, /job 33/);
  assert.match(line, /bin\/foo\.test\.mjs/);
  assert.match(line, /at x/, "logLine keeps the tail's last lines");
  assert.ok(!line.includes("line1"), "only the last lines of the tail are logged");
}

// First landing is the culprit.
{
  const r = findCulprit({ landings, failingTests, runTestsAt: runner(0) });
  assert.equal(r.culprit.mergeCommit, "aaa111");
  assert.equal(r.flag.jobId, 11);
}

// Last landing is the culprit.
{
  const r = findCulprit({ landings, failingTests, runTestsAt: runner(3) });
  assert.equal(r.culprit.mergeCommit, "ddd444");
}

// Base already fails: flaky or pre-existing — never a revert.
{
  const r = findCulprit({ landings, failingTests, runTestsAt: runner("base") });
  assert.equal(r.culprit, null);
  assert.match(r.reason, /base/);
  assert.match(r.reason, /flaky or pre-existing/);
  assert.match(logLine(r), /culprit: none/);
}

// Nothing fails at the newest landing: the failure did not reproduce.
{
  const r = findCulprit({ landings, failingTests, runTestsAt: runner(-1) });
  assert.equal(r.culprit, null);
  assert.match(r.reason, /did not reproduce/);
}

// Degenerate inputs.
{
  assert.equal(findCulprit({ landings: [], failingTests, runTestsAt: runner(0) }).culprit, null);
  assert.equal(findCulprit({ landings, failingTests: [], runTestsAt: runner(0) }).culprit, null);
  assert.equal(findCulprit({ landings, failingTests }).culprit, null, "no runner");
  assert.equal(logLine(null), "culprit: none (unknown)");
}

// A custom base ref is honored.
{
  const calls = [];
  const custom = (commit, tests) => {
    calls.push(commit);
    const fail = commit !== "main~5";
    return { passed: !fail, failed: fail ? [{ test: "bin/foo.test.mjs", tail: "x" }] : [] };
  };
  const r = findCulprit({ landings, failingTests, runTestsAt: custom, base: "main~5" });
  assert.equal(r.culprit.mergeCommit, "aaa111");
  assert.equal(calls[0], "main~5");
}

console.log("constance-culprit: tests passed");
