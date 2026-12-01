// constance-autolandrun.mjs — the executor half of auto-landing. The pure
// halves live next door: constance-autoland.mjs decides (landDecision) and
// shapes the steps (planLanding), constance-affected.mjs picks the .test.mjs
// files a job's diff can reach, and constance-landsuite.mjs runs the
// every-10-landings full suite and blames its red on one merge.
//
// Everything with a side effect is injected through `deps`, so this file
// itself never touches git or spawns a process:
//
//   deps.settings             object or () => object; constanceAutoLand === false
//                             skips everything (default on)
//   deps.changedPaths(job)    optional; job.changedPaths / job.changedFiles also read
//   deps.diffInsideFiles(job) optional; job.diffInsideFiles wins when present
//   deps.runSuite(dir, tests) required; runs the repo-relative .test.mjs list in
//                             dir (the copy's worktree) and resolves to
//                             { ran, passed, failed: [{ test, tail }] } — or
//                             { results: [{ test, ok, tail }] }, or the
//                             runSuite { ok, failed, output } shape
//   deps.withMergeLock(fn)    required; fn MUST be synchronous — the real merge
//                             lock throws on a promise, and the affected tests
//                             always run OUTSIDE it
//   deps.selfMergeBranch(repo, branch)  required; the `merge --no-ff`,
//                             mergeBranch-shaped ({ ok, commit, conflict, output })
//   deps.rebase({ worktree, repo, branch })  required; { ok, moved, conflict? }.
//                             The branch is always rebased before merging and
//                             retested when it moved; without it nothing lands.
//   deps.repoHead(repo)       optional, synchronous; the repo's HEAD sha. When
//                             present, a merge whose commit equals it ("Already
//                             up to date") is reported as nothing to merge.
//   deps.landingLock          optional; a lock path in Constance's state dir.
//                             When set, the WHOLE landing (affected tests
//                             included) runs one at a time across processes —
//                             see withLandingQueue below. Without it landings
//                             race: each merge moves the branch under the
//                             others' retests until one is refused "branch
//                             kept moving during landing".
//
// runFullSuiteDue deps:
//   deps.stateDir             landsuite.json location for due()
//   deps.landedSinceLastRun   landings since the last call (deps.landed too)
//   deps.force                true skips due()'s answer and runs the suite
//                             anyway (due() still runs so its counter
//                             advances); false or absent = today
//   deps.runFullSuite()       the every-10 full suite -> { ok, failing, tail }
//                             (deps.runSuite(dir) with no test list also works)
//   deps.landings             array or () => [{ jobId, mergeCommit }] to blame
//   deps.runTests(upto)       culprit-shaped bisect runner, or
//   deps.runTestsAt(commit)   per-commit runner (base = deps.baseCommit or
//                             <first mergeCommit>~1)

import fs from "node:fs";
import path from "node:path";
import { planLanding, landDecision, autoLandEnabled } from "./constance-autoland.mjs";
import { affectedTests } from "./constance-affected.mjs";
import { due, culprit, plan as suitePlan } from "./constance-landsuite.mjs";
import { staleReason, readStartTime } from "./constance-mergelock.mjs";

const tailText = (v, n = 4000) => String(v ?? "").slice(-n);
const tailLines = (text, n = 20) =>
  String(text || "").replace(/\n+$/, "").split("\n").slice(-n).join("\n");

const settingsOf = (deps) =>
  (typeof deps.settings === "function" ? deps.settings() : deps.settings) || {};

const changedPathsOf = (job, deps) => {
  if (Array.isArray(job.changedPaths)) return job.changedPaths;
  if (Array.isArray(job.changedFiles)) return job.changedFiles;
  if (typeof deps.changedPaths === "function") return deps.changedPaths(job) || [];
  if (Array.isArray(deps.changedPaths)) return deps.changedPaths;
  return [];
};

// The guard's clean bill on a real job record is guardChecked with no
// guardViolation; the fakepool-style job.guardClean field wins when present.
const guardCleanOf = (job) =>
  job.guardClean ?? (job.guardChecked === true ? !(job.guardViolation || []).length : undefined);

const diffInsideOf = (job, deps) =>
  job.diffInsideFiles ?? (typeof deps.diffInsideFiles === "function" ? deps.diffInsideFiles(job) : undefined);

// Normalize whatever deps.runSuite resolved to into landDecision's
// `affected` shape: { ran, passed, failed: [{ test, tail }] }.
function affectedFromSuite(result, tests) {
  const list = Array.isArray(tests) ? tests : [];
  const r = result && typeof result === "object" ? result : {};
  const out = r.output ?? "";
  if (Array.isArray(r.results)) {
    const rs = r.results;
    return {
      ran: rs.length,
      passed: rs.filter((x) => x && x.ok).length,
      failed: rs.filter((x) => !(x && x.ok)).map((x) => ({
        test: String(x?.test ?? x?.name ?? "?"), tail: tailText(x?.tail ?? x?.output),
      })),
    };
  }
  if (Number.isFinite(r.ran) || Number.isFinite(r.passed)
    || (Array.isArray(r.failed) && !("ok" in r) && !("output" in r))) {
    return {
      ran: Number.isFinite(r.ran) ? r.ran : list.length,
      passed: Number.isFinite(r.passed) ? r.passed : 0,
      failed: (Array.isArray(r.failed) ? r.failed : []).map((f) =>
        typeof f === "string"
          ? { test: f, tail: tailText(r.output) }
          : { test: String(f?.test ?? f?.name ?? "?"), tail: tailText(f?.tail ?? f?.output ?? r.output) }),
    };
  }
  if ("ok" in r || "output" in r) {
    // runSuite shape: { ok, failed: [commands], output }. Commands embed the
    // test path; a failure that matches no listed test is still reported.
    const cmds = Array.isArray(r.failed) ? r.failed.map(String) : [];
    const matched = list.filter((t) => cmds.some((c) => c.includes(t)));
    const extra = cmds.filter((c) => !list.some((t) => c.includes(t)));
    const failed = [
      ...matched.map((t) => ({ test: t, tail: tailText(r.output) })),
      ...extra.map((c) => ({ test: c, tail: tailText(r.output) })),
    ];
    if (r.ok === false && !failed.length) failed.push({ test: "(suite)", tail: tailText(r.output) });
    return { ran: list.length, passed: list.length - matched.length, failed };
  }
  return { ran: list.length, passed: 0, failed: list.map((t) => ({ test: t, tail: tailText(out) })) };
}

const mergeReason = (m) => tailText(m?.output || m?.reason || "merge failed", 800);

// Execute a planLanding(job) plan for real. Returns:
//   { landed: true,  status: "merged",  commit, retried }
//   { landed: false, status: "skipped", reason }              auto-land is off
//   { landed: false, status: "refused", reason, log?, retried? }  a gate said no
//   { landed: false, status: "conflict", reason, retried? }   rebase or merge conflict
//   { landed: false, status: "failed",  reason, retried? }    anything else
// Rounds a landing may retry when other landings keep moving the branch, and
// the random back-off between them (CONSTANCE_LAND_RETRY_MS caps it; 0 = none).
export const LAND_ROUNDS = 6;
export function backoffMs(env = process.env, rand = Math.random) {
  const raw = env.CONSTANCE_LAND_RETRY_MS;
  const cap = raw != null && raw !== "" && Number.isFinite(Number(raw)) ? Math.max(0, Number(raw)) : 1500;
  if (cap === 0) return 0;
  const floor = Math.min(200, cap);
  return Math.round(floor + rand() * (cap - floor));
}
async function landBackoff(deps) {
  const ms = typeof deps.backoffMs === "function" ? deps.backoffMs() : backoffMs();
  if (!(ms > 0)) return;
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  await new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------- landing queue
// Ten copies can finish together, and each self-merge process used to run its
// affected tests outside the merge lock and then race the others through
// rebase+merge: every landing that won moved the branch under the rest, whose
// retests then saw yet another move — "branch kept moving during landing"
// until the re-arm cap. deps.landingLock names a lock dir in Constance's
// state dir; while one process holds it the others wait, so a landing's tests
// and merge see a branch only it can move. Same shape as the merge lock
// (constance-mergelock.mjs), async because fn awaits: a dir published by a
// single rename with `owner` already inside, a `<lock>.start` sidecar with
// the holder's pid start time so a recycled pid cannot keep a dead holder's
// lock alive, and a corpse taken over by an atomic rename-aside — only the
// owner ever removes it.
const LANDING_RACED = new Set(["ENOENT", "EEXIST", "ENOTEMPTY", "EISDIR", "ENOTDIR", "EBUSY"]);
const queueSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const queueOwnerText = (lock) => {
  try { return fs.readFileSync(path.join(lock, "owner"), "utf8").trim(); } catch { return null; }
};

// Run fn() holding the landing queue. Waits up to waitMs (default 1 h — a
// queued landing may sit behind a full suite) then throws "another landing is
// still running". pid/alive/startTime are injectable for tests.
export async function withLandingQueue(lock, fn, { waitMs = 60 * 60 * 1000, pollMs = 200, pid = process.pid, alive, startTime } = {}) {
  const self = Number(pid);
  if (!Number.isInteger(self) || self <= 0) throw new TypeError(`withLandingQueue pid must be a positive integer, got ${String(pid)}`);
  if (typeof lock !== "string" || !lock) throw new TypeError(`withLandingQueue lock must be a non-empty path string, got ${String(lock)}`);
  const staleOpts = { alive, startTime };
  const stale = (p) => staleReason(p, staleOpts);
  const startOf = startTime || readStartTime;
  const selfText = String(self);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const until = Date.now() + waitMs;
  for (;;) {
    // Stage the lock next to its final path WITH `owner` inside, then publish
    // with one rename — `lock` never exists without an owner, so a contender's
    // takeover can never move aside a half-made lock of a live new owner.
    const tmp = `${lock}.${self}-${Date.now()}-${Math.random().toString(36).slice(2)}.new`;
    let won = false;
    try {
      fs.mkdirSync(tmp);
      fs.writeFileSync(path.join(tmp, "owner"), selfText);
      fs.renameSync(tmp, lock);
      won = true;
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      if (!LANDING_RACED.has(e.code)) throw e;
    }
    if (won) {
      // The start-time record lets staleReason condemn a recycled pid. It is
      // keyed by pid, so a loser's leftover can never condemn a live lock.
      try {
        const started = startOf(self);
        if (started !== null && started !== undefined && Number.isFinite(Number(started)))
          fs.writeFileSync(`${lock}.start`, `${self} ${started}`);
      } catch {}
      break;
    }
    if (stale(lock) !== "") {
      // Re-check right before the aside-rename: the corpse may have been
      // released or replaced meanwhile. rename(2) moves exactly one path, so
      // of two contenders only one wins; the loser gets ENOENT and retries.
      const judged = queueOwnerText(lock);
      if (stale(lock) !== "") {
        const aside = `${lock}.gone-${self}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        try {
          fs.renameSync(lock, aside);
          try { fs.renameSync(`${lock}.start`, `${aside}.start`); } catch {}
          if (queueOwnerText(aside) === judged && stale(aside) !== "") {
            try { fs.rmSync(aside, { recursive: true, force: true }); } catch {}
            try { fs.rmSync(`${aside}.start`, { force: true }); } catch {}
          } else {
            // Whatever sits at `aside` is not the corpse judged: put it back
            // when `lock` is still free, else leave it with a note rather
            // than delete a lock that may belong to a live holder.
            let back = false;
            if (!fs.existsSync(lock)) {
              try { fs.renameSync(aside, lock); back = true; } catch {}
              if (back) { try { fs.renameSync(`${aside}.start`, `${lock}.start`); } catch {} }
            }
            if (!back) {
              try {
                fs.writeFileSync(path.join(aside, "constance-landing-queue-note"),
                  `moved aside during a takeover race and could not be put back: ${lock} was re-created meanwhile\n`);
              } catch {}
            }
          }
        } catch (e2) {
          if (!LANDING_RACED.has(e2.code)) throw e2;
        }
      }
    }
    if (Date.now() > until) throw new Error("another landing is still running");
    await queueSleep(pollMs);
  }
  try {
    return await fn();
  } finally {
    if (queueOwnerText(lock) === selfText) {
      try { fs.rmSync(lock, { recursive: true, force: true }); } catch {}
      try {
        const rec = fs.readFileSync(`${lock}.start`, "utf8").trim().split(/\s+/);
        if (Number(rec[0]) === self) { try { fs.rmSync(`${lock}.start`, { force: true }); } catch {} }
      } catch {}
    }
  }
}

export async function runLanding(job = {}, deps = {}) {
  const settings = settingsOf(deps);
  if (!autoLandEnabled(settings)) return { landed: false, status: "skipped", reason: "auto-land is off" };
  if (!job || typeof job !== "object" || !job.dir) {
    return { landed: false, status: "failed", reason: "job has no dir" };
  }
  for (const name of ["runSuite", "withMergeLock", "selfMergeBranch"]) {
    if (typeof deps[name] !== "function") {
      return { landed: false, status: "failed", reason: `missing dep ${name}` };
    }
  }
  // deps.landingLock queues whole landings so concurrent copies never move
  // the branch under each other's retests; a refused queue wait is a plain
  // landing failure, same as any other error below.
  const lockPath = typeof deps.landingLock === "string" && deps.landingLock ? deps.landingLock : "";
  if (!lockPath) return landOnce(job, deps, settings);
  try {
    return await withLandingQueue(lockPath, () => landOnce(job, deps, settings), {
      waitMs: Number.isFinite(deps.landingLockWaitMs) ? deps.landingLockWaitMs : undefined,
      pollMs: Number.isFinite(deps.landingLockPollMs) ? deps.landingLockPollMs : undefined,
    });
  } catch (e) {
    return { landed: false, status: "failed", reason: tailText(e?.message || e, 400) };
  }
}

async function landOnce(job, deps, settings) {
  try {
    const plan = planLanding(job);
    if (!plan.some((s) => s.kind === "test") || !plan.some((s) => s.kind === "landing")) {
      return { landed: false, status: "failed", reason: "empty landing plan" };
    }

    const repo = job.dir;
    const worktree = job.worktree || job.dir;
    const branch = job.branch || "";
    // The .test.mjs list comes from the job's diff, not from job.tests: the
    // plan's steps carry the shape, affectedTests carries what can break.
    const affected = affectedTests(job.worktree || repo, changedPathsOf(job, deps));
    const tests = Array.isArray(affected.tests) ? affected.tests : [];

    const runAffected = async () => affectedFromSuite(await deps.runSuite(worktree, tests), tests);
    const decideOn = (aff) => landDecision({
      guardClean: guardCleanOf(job),
      diffInsideFiles: diffInsideOf(job, deps),
      affected: aff,
      enabled: autoLandEnabled(settings),
    });

    // Step 1 (outside the lock): the affected tests gate the landing.
    const first = decideOn(await runAffected());
    if (!first.land) {
      return { landed: false, status: "refused", reason: first.reason, log: first.log };
    }

    // Steps inside the lock must stay synchronous: the real withMergeLock
    // releases and throws if fn returns a promise. A landing without a rebase
    // step would merge having run the tests only on the pre-rebase tree, so it
    // is refused instead.
    if (typeof deps.rebase !== "function" && typeof deps.rebaseBranch !== "function") {
      return { landed: false, status: "refused", reason: "no rebase step" };
    }
    const rebase = () => {
      const rb = typeof deps.rebase === "function"
        ? deps.rebase({ worktree, repo, branch })
        : deps.rebaseBranch(worktree, repo, branch);
      if (rb && rb.conflict) return { conflict: true, reason: rb.reason || rb.output || "rebase conflict" };
      if (rb && rb.ok === false) return { failed: true, reason: rb.reason || rb.output || "rebase failed" };
      return { moved: !!(rb && rb.moved) };
    };

    const headSha = (rp) => (typeof deps.repoHead === "function" ? String(deps.repoHead(rp) || "") : "");
    let headBefore = "";

    // Lock hold #1: rebase; merge in the same hold only when it did not move
    // the branch. A moved branch retests outside the lock, then each later
    // hold rebases again before merging — another landing may have landed
    // while the tests ran, and the merge must combine only what they saw.
    const held = await deps.withMergeLock(() => {
      const rb = rebase();
      if (rb.conflict || rb.failed) return rb;
      if (rb.moved) return { moved: true };
      headBefore = headSha(repo);
      return { merge: deps.selfMergeBranch(repo, branch) };
    });
    if (held && held.conflict) {
      return { landed: false, status: "conflict", reason: held.reason };
    }
    if (held && held.failed) {
      return { landed: false, status: "failed", reason: held.reason };
    }

    let merge = held && held.merge;
    let retried = false;
    if (held && held.moved) {
      retried = true;
      const again = decideOn(await runAffected());
      if (!again.land) {
        return { landed: false, status: "refused", reason: again.reason, log: again.log, retried: true };
      }
      // Up to LAND_ROUNDS holds: a hold whose rebase moved again releases the
      // lock, waits a short random back-off, reruns the affected tests outside
      // it (the lock's fn must stay synchronous), then the next hold rebases
      // once more. A branch that still moves on the last round is refused.
      for (let round = 0; ; round++) {
        const res = await deps.withMergeLock(() => {
          const rb = rebase();
          if (rb.conflict) return { ok: false, conflict: true, output: rb.reason };
          if (rb.failed) return { ok: false, output: rb.reason };
          if (rb.moved) return { moved: true };
          headBefore = headSha(repo);
          return deps.selfMergeBranch(repo, branch);
        });
        if (res && res.moved) {
          if (round >= LAND_ROUNDS - 1) {
            return { landed: false, status: "refused", reason: "branch kept moving during landing", retried: true, attempts: round + 2 };
          }
          retried = true;
          // Many copies finishing at once keep moving the branch under each
          // other: back off a short random while so the landings spread out,
          // then retest on the next rebase (never merge untested work).
          await landBackoff(deps);
          const movedAgain = decideOn(await runAffected());
          if (!movedAgain.land) {
            return { landed: false, status: "refused", reason: movedAgain.reason, log: movedAgain.log, retried: true };
          }
          continue;
        }
        merge = res;
        break;
      }
    }

    const m = merge || {};
    if (m.ok) {
      // Same guard selfMerge() applies: "Already up to date" leaves HEAD where
      // it was and m.commit is the pre-merge HEAD, not a merge of this branch.
      // Reporting it as merged would put a real prior commit in reviews.json
      // for this job, so it is nothing to merge instead.
      if (headBefore && m.commit && m.commit === headBefore) {
        return { landed: false, status: "refused", reason: "nothing to merge", retried };
      }
      return { landed: true, status: "merged", commit: m.commit || "", retried };
    }
    if (m.conflict) return { landed: false, status: "conflict", reason: mergeReason(m), retried };
    return { landed: false, status: "failed", reason: mergeReason(m), retried };
  } catch (e) {
    return { landed: false, status: "failed", reason: tailText(e?.message || e, 400) };
  }
}

const failingName = (r) => {
  const f = r?.failing;
  const one = Array.isArray(f) ? f[0] : f;
  if (one && typeof one === "object") return String(one.test ?? one.name ?? "");
  return String(one ?? "");
};

// One line for a red suite run: the failing test plus the last 20 output lines.
const suiteLog = (r, prefix = "suite failed") => {
  const test = failingName(r) || (Array.isArray(r?.failed) && r.failed[0] ? String(r.failed[0]) : "") || "unknown test";
  const tail = tailLines(r?.tail ?? r?.output);
  return `${prefix}: ${test}${tail ? `\n${tail}` : ""}`;
};

// Every FULL_SUITE_EVERY landings the whole suite runs once in the background.
// due() decides; deps.runFullSuite (or deps.runSuite(dir) with no test list)
// runs it at HEAD. On red, culprit() bisects deps.landings through
// deps.runTests / deps.runTestsAt and plan() turns the culprit into
// { revert, flag, log }. Returns null when not due, { ok: true } when green
// or nothing clean to blame, and { ok: false, revert, flag, log } on red.
export async function runFullSuiteDue(deps = {}) {
  const stateDir = deps.stateDir;
  if (!stateDir) return null;
  const landedRaw = typeof deps.landedSinceLastRun === "function"
    ? deps.landedSinceLastRun()
    : deps.landedSinceLastRun ?? deps.landed ?? 0;
  const landed = Number(landedRaw);
  const isDue = due(stateDir, { landedSinceLastRun: Number.isFinite(landed) && landed > 0 ? landed : 0 });
  if (!isDue && !deps.force) return null;

  try {
    const head = typeof deps.runFullSuite === "function"
      ? deps.runFullSuite
      : typeof deps.runSuite === "function"
        ? () => deps.runSuite(deps.repo ?? deps.dir)
        : null;
    const headResult = head ? await head() : null;

    // Green (or no runner injected and nothing to bisect): nothing to do.
    if (!headResult || headResult.ok !== false) {
      if (headResult) return { ok: true };
    } else {
      // Red at HEAD: try to name the merge that broke it.
      const landings = typeof deps.landings === "function" ? deps.landings() : deps.landings;
      const list = Array.isArray(landings) ? landings : [];
      const runTests = typeof deps.runTests === "function" ? deps.runTests
        : typeof deps.runTestsAt === "function"
          ? async (upto) => deps.runTestsAt(upto < 0
            ? (deps.baseCommit ?? `${list[0]?.mergeCommit ?? "HEAD"}~1`)
            : list[upto]?.mergeCommit)
          : null;
      if (list.length && runTests) {
        const p = suitePlan(await culprit(list, runTests));
        if (p) return { ok: false, ...p };
      }
      return { ok: false, red: true, revert: null, flag: null, log: suiteLog(headResult) };
    }

    // No head runner: fall back to the bisect alone — culprit's newest run is
    // the suite at the newest landing, so a green one still reads as ok.
    const landings = typeof deps.landings === "function" ? deps.landings() : deps.landings;
    const list = Array.isArray(landings) ? landings : [];
    const runTests = typeof deps.runTests === "function" ? deps.runTests
      : typeof deps.runTestsAt === "function"
        ? async (upto) => deps.runTestsAt(upto < 0
          ? (deps.baseCommit ?? `${list[0]?.mergeCommit ?? "HEAD"}~1`)
          : list[upto]?.mergeCommit)
        : null;
    if (!list.length || !runTests) {
      return { ok: false, red: true, revert: null, flag: null, log: "full suite due but no suite runner was injected" };
    }
    const p = suitePlan(await culprit(list, runTests));
    return p ? { ok: false, ...p } : { ok: true };
  } catch (e) {
    return { ok: false, error: tailText(e?.message || e, 400), revert: null, flag: null, log: tailText(e?.message || e, 400) };
  }
}
