// Constance's culprit finder: when the background full suite goes red after a
// batch of landings, bisect over the landings in order to name the one whose
// merge commit first makes the failing tests fail. `runTestsAt(commit, tests)`
// is injected (it checks out the commit and runs only `tests`); each landing's
// mergeCommit already contains every earlier landing, so the first failing
// merge is the culprit. The commit before the first landing is the base —
// expressed as `<first mergeCommit>~1` unless `base` is given — and if the base
// already fails the breakage is flaky or pre-existing: never revert then.

// First failing test entry of a runTestsAt result, normalized to {test, tail}.
function firstFailure(result, failingTests) {
  const failed = Array.isArray(result?.failed) ? result.failed : [];
  const f = failed.find((x) => x && (x.test || x.name)) || failed[0];
  if (!f) return null;
  const test = f.test || f.name || String(f);
  const known = failingTests.find((t) => t.test === test);
  return { test, tail: f.tail ?? f.output ?? known?.tail ?? "" };
}

export function findCulprit({ landings = [], failingTests = [], runTestsAt, base } = {}) {
  const commits = landings.map((l) => l?.mergeCommit).filter(Boolean);
  const tests = failingTests.filter((t) => t && t.test);
  if (!commits.length) return { culprit: null, reason: "no landings to bisect" };
  if (!tests.length) return { culprit: null, reason: "no failing tests to check" };
  if (typeof runTestsAt !== "function") return { culprit: null, reason: "no runTestsAt runner" };

  const baseCommit = base ?? `${commits[0]}~1`;
  const cache = new Map();
  const run = (commit) => {
    if (!cache.has(commit)) cache.set(commit, runTestsAt(commit, tests));
    return cache.get(commit);
  };
  const fails = (commit) => {
    const r = run(commit);
    return Array.isArray(r?.failed) && r.failed.length > 0 ? r : null;
  };

  const baseFail = fails(baseCommit);
  if (baseFail) {
    const f = firstFailure(baseFail, tests);
    return { culprit: null, reason: `the base ${baseCommit} already fails${f ? ` (${f.test})` : ""}: flaky or pre-existing, not a landing` };
  }
  if (!fails(commits[commits.length - 1])) {
    return { culprit: null, reason: "the newest landing passes: the failure did not reproduce (flaky)" };
  }

  // Smallest landing index whose merge commit fails. Bisect assumes the suite
  // stays red once it goes red; the boundary check below catches a lie.
  let lo = 0, hi = commits.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fails(commits[mid])) hi = mid; else lo = mid + 1;
  }
  const at = fails(commits[lo]);
  const before = lo > 0 ? fails(commits[lo - 1]) : null;
  if (!at || before) {
    return { culprit: null, reason: "bisect did not find a clean boundary: results are not monotone (flaky)" };
  }

  const landing = landings.find((l) => l?.mergeCommit === commits[lo]);
  const mergeCommit = commits[lo];
  const f = firstFailure(at, tests);
  return {
    culprit: { jobId: landing?.jobId ?? null, mergeCommit },
    revert: ["git", "revert", "-m", "1", mergeCommit],
    flag: {
      jobId: landing?.jobId ?? null,
      reason: `first landing whose merge fails the suite (passes at ${lo ? commits[lo - 1] : baseCommit})`,
      test: f?.test ?? tests[0].test,
      tail: f?.tail ?? tests[0].tail ?? "",
    },
  };
}

// One plain log line: the failing test plus the last lines of its output.
export function logLine(result) {
  const c = result?.culprit;
  if (!c) return `culprit: none (${result?.reason || "unknown"})`;
  const tail = String(result.flag?.tail || "").trim().split("\n").filter(Boolean).slice(-3).join(" | ");
  return `culprit: job ${result.flag?.jobId ?? "?"} broke the suite at ${c.mergeCommit} — ${result.flag?.test || "?"} still fails${tail ? ` — ${tail}` : ""}`;
}
