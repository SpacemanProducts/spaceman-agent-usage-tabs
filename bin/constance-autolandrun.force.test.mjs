// Constance auto-land force tests: runFullSuiteDue() honors deps.force so a
// caller can run the every-10-landings suite check on demand instead of
// waiting for the cadence. Without force the cadence still gates: one landing
// is nowhere near FULL_SUITE_EVERY, so nothing runs. With force the suite
// runs once even at landedSinceLastRun:1, and a red suite still goes through
// the culprit bisect. State dirs are mkdtemp throwaways — never the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpBase = (() => {
  for (const base of ["/var/tmp", path.join(os.homedir(), ".cache"), os.tmpdir()]) {
    if (!path.isAbsolute(base)) continue;
    try { fs.accessSync(base, fs.constants.W_OK); return base; } catch {}
  }
  return os.tmpdir();
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-autolandrun-force-"));

const { runFullSuiteDue } = await import("./constance-autolandrun.mjs");

// No force: a single landing is under the cadence, so the call returns null
// and the suite runner is never touched.
{
  const stateDir = path.join(root, "no-force");
  let ran = 0;
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 1,
    runFullSuite: async () => { ran++; return { ok: true }; },
  });
  assert.equal(r, null, "one landing without force is not due");
  assert.equal(ran, 0, "runFullSuite was not called");
}

// force: true bypasses the cadence — the suite runs once even though only one
// landing is reported.
{
  const stateDir = path.join(root, "force-green");
  let ran = 0;
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 1,
    force: true,
    runFullSuite: async () => { ran++; return { ok: true, failing: null, tail: "" }; },
  });
  assert.equal(ran, 1, "force runs the suite exactly once");
  assert.deepEqual(r, { ok: true }, "a green forced run reports ok");
}

// force + red suite: the culprit bisect still runs — the injected runTests
// sees the per-commit runs and the result names the merge that broke it.
{
  const stateDir = path.join(root, "force-red");
  const landings = [
    { jobId: "job-1", mergeCommit: "sha-1" },
    { jobId: "job-2", mergeCommit: "sha-2" },
  ];
  let suiteRan = 0;
  let testRuns = 0;
  const r = await runFullSuiteDue({
    stateDir,
    landedSinceLastRun: 1,
    force: true,
    runFullSuite: async () => { suiteRan++; return { ok: false, failing: "bin/bad.test.mjs", tail: "boom tail" }; },
    landings,
    runTests: async (upto) => {
      testRuns++;
      return upto < 1
        ? { ok: true, failing: null, tail: "ok" }
        : { ok: false, failing: "bin/bad.test.mjs", tail: "boom tail" };
    },
  });
  assert.equal(suiteRan, 1, "the forced suite ran once at HEAD");
  assert.ok(testRuns > 0, "the red suite triggered the culprit bisect");
  assert.equal(r.ok, false, "a red forced run reports not ok");
  assert.equal(r.revert, "sha-2", "revert the culprit merge");
  assert.equal(r.flag, "job-2", "flag the culprit job");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-autolandrun.force: tests passed");
