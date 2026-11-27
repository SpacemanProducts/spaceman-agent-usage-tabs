// Constance auto-land: a finished copy lands itself when its own checks pass,
// replacing the old self-merge decision (which failed every time: it demanded
// the whole suite green for every tiny job). The gate is the guard's clean
// bill, a diff inside the job's allowed files, and the project's AFFECTED
// tests only — never the full suite, which runs once every FULL_SUITE_EVERY
// landings and once at every goal end instead.
//
// Everything here is pure data or pure functions; the caller injects and runs
// the steps planLanding returns. Nothing in this file spawns, locks or merges.

export const FULL_SUITE_EVERY = 10;

// Auto-land is on unless the owner turned it off in settings.json.
export function autoLandEnabled(settings = {}) {
  return settings.constanceAutoLand !== false;
}

const tailLines = (text, n = 20) =>
  String(text || "").replace(/\n+$/, "").split("\n").slice(-n).join("\n");

// The land/no-land decision. `affected` is the result of running only the
// tests the job's diff can reach: { ran, passed, failed: [{ test, tail }] }.
// On a refusal `reason` says why in one line and `log` (when tests failed)
// names each failing test followed by the last 20 lines of its output.
export function landDecision({ guardClean, diffInsideFiles, affected = {}, enabled = true } = {}) {
  if (!enabled) return { land: false, reason: "auto-land is off" };
  if (!guardClean) return { land: false, reason: "guard check failed" };
  if (!diffInsideFiles) return { land: false, reason: "diff reaches outside the job's allowed files" };
  const { ran = 0, passed = 0, failed = [] } = affected;
  if (!ran) return { land: false, reason: "no affected tests ran" };
  if (failed.length) {
    const log = failed.map((f) => `${f.test}\n${tailLines(f.tail)}`).join("\n\n");
    return { land: false, reason: `affected tests failed: ${failed.map((f) => f.test).join(", ")}`, log };
  }
  if (passed !== ran) return { land: false, reason: `only ${passed} of ${ran} affected tests passed` };
  return { land: true };
}

// The ordered landing plan. The affected tests run FIRST, outside the merge
// lock (they are the slow part and must never hold it). The lock is taken
// only for the rebase + `merge --no-ff`; when the rebase moved the branch the
// affected tests run once more outside the lock and the merge is retried
// once. `tests` on a job is the caller's affected-test list (commands or
// specs); an empty list still yields the plan — the executor decides what an
// empty affected set means.
export function planLanding(job = {}) {
  const tests = Array.isArray(job.tests) ? job.tests : Array.isArray(job.affectedTests) ? job.affectedTests : [];
  return [
    { name: "affected-tests", kind: "test", tests, lock: false, sandbox: "suite" },
    {
      name: "rebase-and-merge", kind: "landing", lock: true, noFf: true, retryOnce: true,
      onRebaseMoved: { kind: "test", tests, lock: false, sandbox: "suite" },
    },
  ];
}

// Counts landings in a plain state object the caller saves. `landed` is true
// only for a landing that actually happened. runFullSuite is true on every
// FULL_SUITE_EVERY-th landing so the suite still gets exercised regularly.
export function landingCounter(state = {}, landed = false) {
  const next = { ...(state || {}), landed: (state?.landed || 0) + (landed ? 1 : 0) };
  return { state: next, runFullSuite: landed === true && next.landed % FULL_SUITE_EVERY === 0 };
}

// The full suite always runs once when a goal ends, whatever the landing
// count says — a goal's last merge is the one most worth re-checking whole.
export function fullSuiteAtGoalEnd() {
  return true;
}
