// constance-landing.mjs — the landing code split out of constance.mjs: the
// controller's commit for a finished job (commitForJob), the self-merge path
// (maybeSelfMerge/spawnSelfMerge/runSelfMerge), and the accept/send-back merge
// and revert paths (review, acceptMerge, reviewMerged, batchReviewCmd and their
// helpers). Shared state comes from constance-ctx.mjs — never constance.mjs
// (that would be an import cycle). The two pieces that stayed in constance.mjs
// — sweep() and autoNext() — are bound once by bindLandingDeps() before any
// command runs, the same pattern as bindStatusDeps() in constance-statusview.mjs.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { SELF, ENV, store, arg, out, fail, runDir, readSettings, readData, judged, limitOf, copySlots } from "./constance-ctx.mjs";
import { safeGit, trackedDirty } from "./constance-git.mjs";
import { dirtyPaths } from "./constance-guard.mjs";
import { mergeBranch, dropWorktree, repoBranch } from "./constance-worktree.mjs";
import { withLock } from "./constance-mergelock.mjs";
import { selfMerge, selfMergeBranch, runSuite, testCommands, addPending, markReviewed, revertMerge } from "./constance-selfmerge.mjs";
import { autoLandEnabled } from "./constance-autoland.mjs";
import { runLanding } from "./constance-autolandrun.mjs";
import { settling } from "./constance-jobs.mjs";
import { sendBackAdvice } from "./constance-retry.mjs";
import { recordReview, readScorecard, rankAgents } from "./constance-scorecard.mjs";
import { finishRecord } from "./constance-joblog.mjs";
import { preferOrder } from "./constance-agents.mjs";
import { handOut } from "./constance-handouts.mjs";
import { riskOf, reviewPrompt, parseVerdict, route } from "./constance-firstreview.mjs";
import { batches, batchPrompt, parseVerdicts, applyVerdicts } from "./constance-batchreview.mjs";
import { insidePluginsDir } from "./scratch-root.mjs";
import { keepTokens } from "./constance-statusview.mjs";

// The pieces of the landing code that stayed in constance.mjs: sweep()
// refreshes job statuses before a review, autoNext() hands the next queued
// task to the same agent after an accept. Bound once by constance.mjs at
// startup; calling one before the bind throws.
let hooks = {};
export function bindLandingDeps(d) { hooks = d; }
const dep = (name) => {
  const f = hooks[name];
  if (typeof f !== "function") throw new Error(`constance-landing: ${name} is not bound (constance.mjs must call bindLandingDeps first)`);
  return f;
};

// Same containment rule the guard uses: a changed path is covered by a file
// entry when they match, the entry is "." or names the path's folder.
const normRel = (p) => String(p).replace(/^\.\//, "").replace(/\/+$/, "");
export function coversPath(files, p) {
  const b = normRel(p);
  return files.some((f) => { const a = normRel(f); return a === b || a === "." || b === a + "/" || a.startsWith(b + "/") || b.startsWith(a + "/"); });
}

// The controller's commit: workers can't write git data, so Constance commits a
// finished job's work for it, on the host, with the hardened git
// (constance-git.mjs). Only paths that (a) changed during the run (not dirty
// before it) and (b) are inside the job's own file list are staged; anything
// else stays in the tree for the guard's report. A read-only job never gets a
// commit. The commit becomes the job's `commit`. A busy index (another git
// command in the same folder) is retried for a few seconds; a commit that still
// fails is logged and the work stays uncommitted for her review.
export function commitForJob(j) {
  try {
    const files = j.files || [];
    if (!files.length || j.commit && j.controllerCommit) return;
    const dir = runDir(j);
    const before = new Set(j.guardBefore?.dirty || []);
    const covered = dirtyPaths(dir).filter((p) => coversPath(files, p) && !isProtectedPath(p));
    const paths = covered.filter((p) => !before.has(p));
    if (!paths.length) {
      // Every covered path was already dirty before the run, so the job's
      // edits to it can't be committed apart from the owner's own: say so
      // instead of returning silently.
      if (covered.length) store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id}'s edits to pre-dirty paths (${covered.join(", ")}) were left uncommitted in ${dir} for review.` });
      return;
    }
    const first = String(j.summary || j.task || "").split("\n")[0].trim().slice(0, 72) || "work";
    const msg = `${j.worker || j.agent} (job ${j.id}): ${first}\n\nCommitted by Constance for ${j.agent}; files: ${paths.join(", ")}`;
    let r = null;
    for (let i = 0; i < 40; i++) {
      r = safeGit(dir, ["add", "-A", "--", ...paths]);
      if (r.status === 0) r = safeGit(dir, ["commit", "-q", "--no-verify", "-m", msg, "--", ...paths]);
      if (r.status === 0 || !/index\.lock|unable to (create|lock)/i.test(`${r.stderr}${r.stdout}`)) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
    if (r.status !== 0) {
      store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Couldn't commit job ${j.id}'s work (${(r.stderr || r.stdout || "").trim().slice(-200)}); it is left uncommitted in ${dir}.` });
      return;
    }
    const head = safeGit(dir, ["rev-parse", "HEAD"]).stdout.trim();
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.commit = head; x.controllerCommit = true; x.committedFiles = paths; } });
    j.commit = head; j.controllerCommit = true;
  } catch (e) {
    store.log({ kind: "note", job: j?.id, agent: j?.agent, text: `Couldn't commit job ${j?.id}'s work: ${e.message}` });
  }
}

// Paths only Constance may write: a job may never list them, and her commit
// never stages them.
export function isProtectedPath(p) {
  const n = normRel(p);
  return n === ".git" || n.startsWith(".git/") || n === ".constance" || n.startsWith(".constance/");
}

// ---------------------------------------------------------------- self-merge and slot filling
// A finished copy whose guard is clean, whose branch only touches its allowed
// files and whose project has a real test command merges itself at once
// (constance-selfmerge.mjs runs that suite sandboxed first, then merges,
// with one rebase-and-retry on conflict). The merge lands in reviews.json for
// Constance's background review — accept confirms it, send-back reverts it.
// A flagged conflict is marked "conflict" and keeps its worktree, exactly like
// a review-time one; anything else stays "finished" for the normal review.
// constanceSelfMerge: false turns it all off. Best-effort only: a failure is
// logged and the sweep moves on, never blocked — the merge itself runs in a
// detached `selfmerge` process so the suite never stalls a status call.
export const reviewsFile = () => path.join(store.dir, "reviews.json");
export const selfMergeOn = () => readSettings().constanceSelfMerge !== false;

// A landing refused because the branch kept moving during landing gets another
// try: runSelfMerge records a re-arm (landRearms + landRearmAt) and the next
// sweeps re-run it once the cooldown passes, at most LAND_REARM_MAX times per
// job. After that the job simply stays finished for the normal review, with
// mergeError keeping the reason. CONSTANCE_LAND_REARM_MS shortens the cooldown
// in tests (default 60 s).
export const LAND_REARM_MAX = 2;
export const landRearmMs = () => {
  const raw = process.env.CONSTANCE_LAND_REARM_MS;
  const n = raw == null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60e3;
};
// True while a tried job's re-arm cooldown has passed and re-arms remain.
export const landingRearmDue = (j, now = Date.now()) =>
  !!j && j.selfMergeTried === true && !j.selfMerging
  && (j.landRearms || 0) < LAND_REARM_MAX
  && Number.isFinite(j.landRearmAt) && now >= j.landRearmAt;

// Record one re-arm for a landing that kept moving, or leave the job for
// review once LAND_REARM_MAX re-arms are spent. Returns { rearmed, waitMs }.
export function rearmLanding(id, reason) {
  const j = store.read().jobs.find((k) => k.id === id);
  if (!j || j.status !== "finished") return { rearmed: false };
  const rearms = j.landRearms || 0;
  if (rearms >= LAND_REARM_MAX) {
    store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x && x.status === "finished") x.mergeError = reason; });
    store.log({ kind: "note", job: id, agent: j.agent, worker: j.worker, text: `self-merge of ${j.branch || "the branch"} kept moving during landing after ${LAND_REARM_MAX} re-arms; left for review.` });
    return { rearmed: false };
  }
  const ms = landRearmMs();
  store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x && x.status === "finished") { x.landRearms = rearms + 1; x.landRearmAt = Date.now() + ms; x.mergeError = reason; } });
  store.log({ kind: "note", job: id, agent: j.agent, worker: j.worker, text: `self-merge of ${j.branch || "the branch"} kept moving during landing; re-armed ${rearms + 1}/${LAND_REARM_MAX} in ${Math.round(ms / 1000)}s.` });
  return { rearmed: true, waitMs: ms };
}

// The agent's own word ("tests pass" in its report) is never a merge signal:
// a self-merge needs the project's real test commands (testCommands in
// constance-selfmerge.mjs), run sandboxed. A project without one never
// self-merges; its copies wait for her normal review.
// The files j.branch changed against the merge-base with the repo's current
// branch — the same diff branchDiffOk gates on. Auto-land feeds it to
// affectedTests so only the tests the change can reach run. Unreadable git
// means null.
function branchChangedPaths(j) {
  const base = safeGit(j.dir, ["merge-base", "HEAD", j.branch]);
  if (base.status !== 0) return null;
  const d = safeGit(j.dir, ["diff", "--name-only", `${base.stdout.trim()}..${j.branch}`]);
  if (d.status !== 0) return null;
  return d.stdout.split("\n").filter(Boolean);
}

// Every file the copy's branch changed against the repo's current branch must
// sit inside the job's allowed list (never .git/ or .constance/). Unreadable
// git means no.
export function branchDiffOk(j) {
  const changed = branchChangedPaths(j);
  if (!changed || !changed.length) return false;
  const allowed = j.files || [];
  return changed.every((p) => coversPath(allowed, p) && !isProtectedPath(p));
}

// The suite is the slow part of a self-merge, so it never runs inside sweep:
// maybeSelfMerge only does the cheap checks, marks the job (selfMergeTried,
// selfMerging — status stays "finished") and spawns `selfmerge ID` detached.
// That process re-checks everything, runs the suite and merge under the merge
// lock, logs the outcome and clears selfMerging; if it dies first, the next
// sweep clears the flag and the normal review takes the job.
export function maybeSelfMerge(j) {
  try {
    if (!selfMergeOn() || !j.worktree || !j.branch) return;
    const fresh = store.read().jobs.find((k) => k.id === j.id);
    // guardChecked with no guardViolation is the guard's clean bill; without it
    // there is no proof the run stayed inside its list, so no self-merge.
    if (!fresh || fresh.status !== "finished" || fresh.selfMerging || fresh.guardViolation?.length || !fresh.guardChecked) return;
    // A job tried once waits for review — except a landing re-armed after the
    // branch kept moving, which tries again once its cooldown has passed.
    const rearming = fresh.selfMergeTried === true && landingRearmDue(fresh);
    if (fresh.selfMergeTried && !rearming) return;
    // Auto-land runs only the tests the branch diff can reach, so it needs no
    // project test command; the self-merge path still does. Either way the
    // checks above run before the flag is set, so a refused job is never left
    // marked selfMerging.
    if (!autoLandEnabled(readSettings()) && !testCommands(fresh.dir).length) {
      store.log({ kind: "note", job: j.id, agent: j.agent, text: `No self-merge for job ${j.id}: ${fresh.dir} has no test command (.constance/rules.md "test: ..." or package.json scripts.test), so it waits for review.` });
      return;
    }
    if (!branchDiffOk(fresh)) return;
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x && x.status === "finished" && (!x.selfMergeTried || landingRearmDue(x))) { x.selfMergeTried = true; x.selfMerging = true; x.selfMergeAt = Date.now(); delete x.settling; delete x.landRearmAt; } });
    const marked = store.read().jobs.find((k) => k.id === j.id);
    if (marked?.selfMerging) spawnSelfMerge(marked);
  } catch (e) {
    store.log({ kind: "note", job: j.id, agent: j.agent, text: `self-merge skipped for job ${j.id}: ${e.message}` });
  }
}

export const clearSelfMerging = (id) => store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x) { delete x.selfMerging; delete x.selfMergePid; delete x.selfMergeAt; } });

// `node constance.mjs selfmerge ID`, detached with its output appended to the
// job's own log. On a spawn failure the flag is cleared so review takes it.
export function spawnSelfMerge(j) {
  let fd = null;
  for (const f of [j.log, path.join(store.dir, `selfmerge-${j.id}.log`)]) {
    if (!f) continue;
    try { fd = fs.openSync(f, "a"); break; } catch {}
  }
  try {
    const child = spawn(process.execPath, [SELF, "selfmerge", String(j.id)], { detached: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"], env: ENV });
    child.unref();
    if (fd !== null) fs.closeSync(fd);
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) x.selfMergePid = child.pid; });
  } catch (e) {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
    clearSelfMerging(j.id);
    store.log({ kind: "note", job: j.id, agent: j.agent, text: `self-merge could not start for job ${j.id}: ${e.message}` });
  }
}

// The auto-land half of a self-merge (constance-autolandrun.mjs runLanding):
// the branch diff picks the affected .test.mjs files, they run sandboxed
// OUTSIDE the merge lock, and the rebase + `merge --no-ff` happen inside it.
// The result is mapped onto the selfMerge() shape the tail of runSelfMerge
// already understands: landed -> merged, conflict -> conflict/flagged,
// anything else -> a plain "didn't land" so the job waits for review.
async function landCopy(j, id) {
  const r = await runLanding(j, {
    settings: readSettings(),
    changedPaths: (job) => branchChangedPaths(job) || [],
    diffInsideFiles: (job) => branchDiffOk(job),
    // runLanding hands repo-relative test paths ("bin/x.test.mjs"); each runs
    // as `node <path>` in the copy's worktree through the same sandboxed
    // suiteLaunch runSuite uses for project commands. A diff no .test.mjs can
    // reach falls back to the project's own checks (testCommands on the repo,
    // as runSelfMerge uses); no checks at all still means no landing.
    runSuite: async (dir, tests) => {
      const list = Array.isArray(tests) ? tests.map(String) : [];
      if (list.length) {
        // Each test runs as `node <path>` through sh -c in the suite box, so
        // only a plain repo-relative .test.mjs name is safe: anything else
        // (shell metacharacters, a leading '-', '..') is skipped and named in
        // the returned log instead of running.
        const safe = (t) => /^[A-Za-z0-9_./-]+\.test\.mjs$/.test(t) && !t.startsWith("-") && !t.includes("..");
        const skipped = list.filter((t) => !safe(t));
        const safeTests = list.filter(safe);
        const note = skipped.length ? `skipped unsafe test path(s): ${skipped.join(", ")}\n` : "";
        if (!safeTests.length) return { ran: 0, passed: 0, failed: [], output: note.trim() };
        const commands = safeTests.map((t) => ({ kind: "test", cmd: `node ${t}` }));
        const r = await runSuite(dir, { commands, env: ENV });
        // runSuite stops at the first failing command (failed = cmd strings),
        // so only the commands up to it ran; count over the safe list only —
        // skipped paths never ran and are never counted as passed.
        const failedCmds = (r.failed || []).map(String);
        const stop = failedCmds.length ? commands.findIndex((c) => c.cmd === failedCmds[0]) : -1;
        const ran = stop >= 0 ? stop + 1 : safeTests.length;
        return {
          ran,
          passed: ran - failedCmds.length,
          failed: failedCmds.map((c) => ({ test: c, tail: String(r.output || "").slice(-2000) })),
          output: note + String(r.output || ""),
        };
      }
      const commands = testCommands(j.dir);
      if (!commands.length) return { ran: 0, passed: 0, failed: [] };
      const r = await runSuite(dir, { commands, env: ENV });
      // runSuite stops at the first failing command (failed = cmd strings), so
      // only the commands up to it ran.
      const failed = r.ok ? [] : (r.failed || []);
      const stop = failed.length ? commands.findIndex((c) => c.cmd === failed[0]) : -1;
      const ran = stop >= 0 ? stop + 1 : commands.length;
      return {
        ran,
        passed: ran - failed.length,
        failed: failed.map((c) => ({ test: c.cmd || String(c), tail: String(r.output || "").slice(-2000) })),
      };
    },
    withMergeLock: (fn) => withMergeLock(fn, { waitMs: 60 * 60 * 1000, pollMs: 200 }),
    // Whole landings queue on a state-dir lock (constance-autolandrun.mjs
    // withLandingQueue): copies finishing together take turns, so one
    // landing's merges can't keep moving the branch under the next's retests.
    landingLock: path.join(store.dir, "landing.lock"),
    // runLanding's "Already up to date" guard: the repo's HEAD read inside the
    // merge lock, right before the merge — same check selfMerge() does.
    repoHead: (repo) => safeGit(repo, ["rev-parse", "HEAD"]).stdout.trim(),
    // Same re-check the selfMerge path's merge callback does: a review that
    // landed while the tests ran wins, and the merge must not fire on a job
    // it already took.
    selfMergeBranch: (repo, branch) => {
      const cur = store.read().jobs.find((k) => k.id === id);
      if (!cur || cur.status !== "finished" || cur.selfMerging !== true) return { ok: false, output: "the job was reviewed while the tests ran" };
      return selfMergeBranch(repo, branch);
    },
    // Same rebase selfMerge() does under the lock: onto the repo's current
    // branch, only when the worktree is clean, aborting a started rebase on
    // conflict. runLanding retests after each move — at most twice — then
    // refuses when the branch keeps moving.
    rebase: ({ worktree, repo }) => {
      const base = repoBranch(repo);
      if (!base) return { ok: true, moved: false };
      const dirty = trackedDirty(worktree);
      if (dirty === null || dirty.length) return { ok: false, reason: dirty ? `worktree has uncommitted changes: ${dirty.slice(0, 5).join(", ")}` : "worktree status unreadable" };
      const head = () => safeGit(worktree, ["rev-parse", "HEAD"]).stdout.trim();
      const before = head();
      const rb = safeGit(worktree, ["rebase", base]);
      if (rb.status !== 0) {
        const gd = safeGit(worktree, ["rev-parse", "--absolute-git-dir"]).stdout.trim();
        if (gd && ["rebase-merge", "rebase-apply"].some((d) => fs.existsSync(path.join(gd, d)))) safeGit(worktree, ["rebase", "--abort"]);
        return { conflict: true, reason: "conflict, rebase failed" };
      }
      return { ok: true, moved: head() !== before };
    },
  });
  if (r.landed) return { merged: true, commit: r.commit || "", retried: !!r.retried };
  const reason = [r.reason, r.log].filter(Boolean).join("\n");
  if (r.status === "conflict") return { merged: false, conflict: true, flagged: true, retried: !!r.retried, reason };
  return { merged: false, reason: reason || r.status || "auto-land did not land" };
}

// The detached half of a self-merge: re-check the job fresh (a review may have
// taken it meanwhile), then the same checks/selfMerge/withMergeLock/drop/log
// work maybeSelfMerge used to do inline — minus the part that blocked sweep.
// With auto-land on (the default) the merge itself is runLanding's
// affected-tests path; constanceAutoLand: false keeps the whole-suite
// selfMerge() exactly as it was.
export async function runSelfMerge(id) {
  const j = store.read().jobs.find((k) => k.id === id);
  if (!j) return;
  try {
    if (j.status !== "finished" || j.selfMerging !== true || j.guardViolation?.length || !j.guardChecked || !j.worktree || !j.branch) return;
    if (refusePluginDirMerge(j)) return;
    if (!branchDiffOk(j)) return;
    const commands = testCommands(j.dir);
    const checks = { guard: true, diff: true };
    // Tests can slow the suite down with CONSTANCE_SELFMERGE_SUITE_DELAY_MS;
    // nothing sets it outside them.
    const delay = Number(process.env.CONSTANCE_SELFMERGE_SUITE_DELAY_MS) || 0;
    const run = (dir) => runSuite(dir, { commands, env: ENV });
    const suite = delay ? (dir) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); return run(dir); } : run;
    // Re-check right before each merge attempt: a review that landed while the
    // suite ran wins, and the merge must not fire on a job it already took.
    const merge = (repo, branch) => {
      const cur = store.read().jobs.find((k) => k.id === id);
      if (!cur || cur.status !== "finished" || cur.selfMerging !== true) return { ok: false, output: "the job was reviewed while the suite ran" };
      return selfMergeBranch(repo, branch);
    };
    // The lock covers the rebase onto the current branch, a re-run of the suite
    // if that brought in new work, and the merge, so wait as long as a live
    // holder needs (a dead one's lock is taken over at once).
    const lock = (fn) => withMergeLock(fn, { waitMs: 60 * 60 * 1000, pollMs: 200 });
    // constanceAutoLand: false keeps the whole-suite selfMerge() exactly as
    // it was; the default runs runLanding's affected-tests auto-land instead.
    const m = autoLandEnabled(readSettings())
      ? await landCopy(j, id)
      : selfMerge({ repo: j.dir, worktree: j.worktree, branch: j.branch, checks, suite, merge, lock });
    if (m.merged) {
      keepTokens(true);
      const did = dropWorktree(j.dir, j.worktree, j.branch, { deleteBranch: true, merged: true });
      // The pending review goes in first, and "merged" and the cleared flag land
      // in one update: `wait` hands out merged jobs, and `review` refuses one
      // still flagged self-merging, so they must never be seen apart.
      addPending(reviewsFile(), { job: j.id, commit: j.commit, branch: j.branch });
      store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x) { x.status = "merged"; x.mergedAt = Date.now(); x.mergeCommit = m.commit || ""; x.worktree = ""; x.cleaned = did.join("; "); delete x.selfMerging; delete x.selfMergePid; } });
      store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `self-merged ${j.branch}${m.commit ? ` (${String(m.commit).slice(0, 9)})` : ""}; ${did.join("; ")}` });
      return;
    }
    // `failed: true` is the dirty-worktree verdict; a failed suite carries the
    // list of failed commands in `failed` too, and goes to the normal review.
    if (m.failed === true) {
      // A copy whose worktree isn't clean can't be rebased or tested as it
      // merges: it failed. "failed" frees its copy slot and its files; the
      // worktree and branch stay for the owner to look at.
      store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x) { x.status = "failed"; x.failedAt = Date.now(); x.mergeError = m.reason || ""; delete x.selfMerging; delete x.selfMergePid; } });
      store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `self-merge failed on ${j.branch}: ${(m.reason || "").slice(-300)}. The copy's slot is free again; its worktree is kept.` });
      return;
    }
    if (m.conflict || m.flagged) {
      store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x) { x.status = "conflict"; x.mergeError = m.reason || ""; delete x.selfMerging; delete x.selfMergePid; } });
      store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `self-merge ${m.conflict ? "conflict" : "failed"} on ${j.branch}: ${(m.reason || "").slice(-300)}` });
      return;
    }
    // A landing refused because the branch kept moving is not a dead end: it
    // is re-armed after a cooldown (bounded by LAND_REARM_MAX) so a later sweep
    // lands it once the other copies finish, instead of sitting finished
    // forever. Every attempt still runs the affected tests after the last
    // rebase inside runLanding — nothing merges untested.
    if ((m.reason || "").includes("branch kept moving during landing")) {
      rearmLanding(id, m.reason || "branch kept moving during landing");
      return;
    }
    store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `self-merge didn't land ${j.branch}: ${m.reason || "unknown"}` });
  } catch (e) {
    store.log({ kind: "note", job: j.id, agent: j.agent, text: `self-merge skipped for job ${j.id}: ${e.message}` });
  } finally {
    clearSelfMerging(id);
  }
}

// Merges into a project (self-merge, accept, a send-back's revert) run one at a
// time across her processes: constance-mergelock.mjs, a pid-owned lock in her
// state dir that is only stale once its holder is gone. Review and revert keep
// the short default wait; a self-merge waits as long as the holder runs.
export function withMergeLock(fn, opts = {}) {
  return withLock(path.join(store.dir, "merge.lock"), fn, opts);
}

// A job whose repo is the live plugin folder must never merge into it: the
// shell's watcher reloads on any write there. resolveDir() refuses the folder
// now; this is the backstop for goals and jobs saved before that (job 1550:
// an old goal's dir was the plugin folder and its jobs merged into it). The
// job is marked "conflict" — the status that already means "left for the
// owner, nothing forced" — with mergeError carrying the reason, and a
// needs-you line is logged. Returns true when it refused.
function refusePluginDirMerge(j) {
  if (!j || typeof j.dir !== "string" || !j.dir || !insidePluginsDir(j.dir)) return false;
  const reason = `${j.dir} is the live plugin folder; nothing was merged`;
  let marked = false;
  try {
    store.update((s) => {
      const x = s.jobs.find((k) => k.id === j.id);
      if (x && x.status === "finished") { x.status = "conflict"; x.mergeError = reason; marked = true; }
    });
  } catch {}
  if (marked) store.log({ kind: "needs-you", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id}: merge refused — ${j.dir} is the live plugin folder.` });
  return true;
}

// Accept means the copy's branch merges into the repo's current branch, then
// its worktree and branch are cleaned up. A conflict aborts the merge, marks the
// job "conflict", keeps the worktree/branch for the owner, and reports — never
// forces anything.
export function mergeAccepted(j) {
  if (!j.worktree || !j.branch) return { ok: true };
  if (refusePluginDirMerge(j)) return { ok: false, output: `${j.dir} is the live plugin folder; nothing was merged` };
  keepTokens(true);
  const m = mergeBranch(j.dir, j.branch);
  if (!m.ok) {
    // A real conflict marks the job "conflict"; anything else (the checkout has
    // uncommitted work, git failed) leaves it finished so it can be accepted
    // again once the checkout is clean.
    if (!m.conflict) { store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `merge of ${j.branch} not done: ${(m.output || "").slice(-300)}` }); return m; }
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "conflict"; x.mergeError = m.output || ""; } });
    store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `merge ${m.conflict ? "conflict" : "failed"} on ${j.branch}: ${(m.output || "").slice(-300)}` });
    return m;
  }
  const did = dropWorktree(j.dir, j.worktree, j.branch, { deleteBranch: true, merged: true });
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.mergedAt = Date.now(); x.mergeCommit = m.commit || ""; x.worktree = ""; x.cleaned = did.join("; "); } });
  store.log({ kind: "merge", job: j.id, agent: j.agent, worker: j.worker, text: `merged ${j.branch} into ${repoBranch(j.dir) || "the current branch"}${m.commit ? ` (${String(m.commit).slice(0, 9)})` : ""}; ${did.join("; ")}` });
  return { ok: true };
}

// A sent-back copy's work is rejected: drop its worktree and branch so temp
// folders don't pile up. The branch is deleted (the work was not merged).
export function cleanupRejected(j) {
  if (!j.worktree) return "";
  keepTokens(true);
  const did = dropWorktree(j.dir, j.worktree, j.branch, { deleteBranch: true });
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.worktree = ""; x.cleaned = did.join("; "); } });
  store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id} sent back; ${did.join("; ") || "worktree cleaned"}.` });
  return did.join("; ");
}

// The scorecard counts every reviewed job once, with its kept tokens and run time.
export function score(j, verdict) {
  try {
    if (!j.worktree) keepTokens(true);   // copies already kept theirs before the merge/cleanup
    const fresh = store.read().jobs.find((x) => x.id === j.id) || j;
    recordReview(store.dir, fresh, verdict);
  } catch (e) { store.log({ kind: "note", job: j.id, text: `Scorecard not updated: ${e.message}` }); }
}

// The job log's finish line (item 10): files touched, when the run ended and
// the review verdict, folded into the job's launch record by readLog.
// Best-effort — a log failure must never change the review's result.
export function logFinish(j, verdict, note) {
  try {
    const cur = store.read().jobs.find((x) => x.id === j.id) || j;
    finishRecord(store.dir, { jobId: cur.id, status: cur.status, filesTouched: cur.committedFiles || cur.changedFiles || [], finishedAt: cur.endedAt || Date.now(), review: { verdict, note } });
  } catch {}
}

export function review() {
  const id = Number(process.argv[3]), verdict = process.argv[4], note = arg("--note");
  if (!["accept", "send-back"].includes(verdict)) fail("Usage: review ID accept|send-back --note TEXT");
  // A done file may have landed since the last sweep: bring statuses up to date
  // first so a just-finished job can be reviewed right away.
  dep("sweep")();
  const found = store.read().jobs.find((x) => x.id === id);
  if (!found) fail(`No job ${id}.`);
  if (found.selfMerging) fail(`Job ${id} is self-merging right now; try again in a moment.`);
  if (settling(found)) fail(`Job ${id} just finished and is still being checked; try again in a moment.`);
  if (found.status === "merged") return reviewMerged(found, verdict, note);
  if (found.status !== "finished") fail(`Job ${id} is ${found.status}; only a finished job can be reviewed.`);
  // Accepting a copy merges its branch: take the merge lock FIRST, and mark the
  // job accepted only once the merge has landed. A busy lock (a self-merge
  // running its suite) is retried; if it stays busy the job is left exactly as
  // it was — still finished — and she is told to try again.
  if (verdict === "accept" && found.worktree) {
    let m;
    try { m = acceptMerge(id); }
    catch (e) { fail(`Job ${id} is still finished: ${e.message}. Nothing changed; run the review again in a minute.`); }
    if (m.gone) fail(`Job ${id} is ${m.gone}; only a finished job can be reviewed.`);
    if (!m.ok) {
      const j = store.read().jobs.find((x) => x.id === id);
      if (m.conflict) score(j, verdict);
      out(m.conflict
        ? `Job ${id}: merging ${found.branch} conflicted: ${(m.output || "").trim().slice(-300)}. Nothing was forced; the worktree and branch were left in place.`
        : `Job ${id} is still finished; ${found.branch} was not merged: ${(m.output || "").trim().slice(-300)}. Nothing was forced or reset; review it again once that is sorted.`);
      return;
    }
    store.log({ kind: "review", job: id, agent: found.agent, worker: found.worker, verdict, text: note });
    const j = store.update((s) => { const x = s.jobs.find((y) => y.id === id); if (x) { x.status = "accepted"; x.reviewNote = note; x.reviewedAt = Date.now(); } return x; });
    score(j, verdict);
    logFinish(j, verdict, note);
    out(`Job ${id} ${j.status}.${dep("autoNext")(j)}`);
    return;
  }
  const j = store.update((s) => { const j = s.jobs.find((x) => x.id === id); if (j) { j.status = verdict === "accept" ? "accepted" : "sent back"; j.reviewNote = note; j.reviewedAt = Date.now(); } return j; });
  store.log({ kind: "review", job: id, agent: j.agent, worker: j.worker, verdict, text: note });
  const cleaned = verdict === "send-back" && j.worktree ? ` ${cleanupRejected(j)}` : "";
  score(j, verdict);
  logFinish(j, verdict, note);
  const extra = verdict === "accept" ? dep("autoNext")(j) : `${cleaned}${(() => { const a = sendBackAdvice(store.read().jobs, j); return a ? ` ${a}` : ""; })()}`;
  out(`Job ${id} ${j.status}.${extra}`);
}

// The merge half of accepting a copy, under the merge lock. Each attempt waits
// up to 10 s for the lock; attempts repeat until CONSTANCE_ACCEPT_WAIT_MS
// (default 100 s, inside a tool call's time limit) has passed, then it throws
// and nothing has changed. Inside the lock the job is re-read: a review or a
// self-merge that got there first wins ({ gone: status }).
export function acceptMerge(id) {
  const until = Date.now() + (Number(process.env.CONSTANCE_ACCEPT_WAIT_MS) || 100e3);
  for (;;) {
    try {
      return withMergeLock(() => {
        const cur = store.read().jobs.find((x) => x.id === id);
        if (!cur || cur.status !== "finished" || cur.selfMerging) return { ok: false, gone: cur ? (cur.selfMerging ? "self-merging" : cur.status) : "gone" };
        return mergeAccepted(cur);
      }, { waitMs: 10e3, pollMs: 200 });
    } catch (e) {
      if (!/another merge is still running/.test(e.message) || Date.now() > until) throw new Error(/another merge/.test(e.message) ? "another merge held the merge lock the whole time" : e.message);
    }
  }
}

// The background review of a self-merged job: accept only confirms the merge
// (the work is already in and its slot frees), send-back reverts the merge
// commit — never a reset, and a failed revert leaves everything as it was.
export function reviewMerged(j, verdict, note) {
  store.log({ kind: "review", job: j.id, agent: j.agent, worker: j.worker, verdict, text: note });
  if (verdict === "accept") {
    markReviewed(reviewsFile(), j.id, "ok");
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "accepted"; x.reviewNote = note; x.reviewedAt = Date.now(); } });
    score(j, "accept");
    logFinish(j, "accept", note);
    out(`Job ${j.id} accepted; its self-merge of ${j.branch || "the branch"} is confirmed.${dep("autoNext")(j)}`);
    return;
  }
  // j.commit is the controller commit on the job's branch, not the merge:
  // reverting it would undo only part of the job's work. With no recorded
  // merge commit there is nothing safe to revert.
  const target = j.mergeCommit;
  if (!target) {
    out(`Job ${j.id} send-back refused: nothing recorded to revert (no mergeCommit); it stays merged and pending.`);
    return;
  }
  const rv = withMergeLock(() => revertMerge(j.dir, target), { waitMs: 90e3, pollMs: 200 });
  if (!rv.ok) {
    out(`Job ${j.id} send-back failed: reverting ${String(target).slice(0, 9)} didn't apply (${(rv.output || "").trim().slice(-300)}). It stays merged and pending; nothing was forced.`);
    return;
  }
  markReviewed(reviewsFile(), j.id, "reverted");
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "sent back"; x.revertedAt = Date.now(); x.reviewNote = note; x.reviewedAt = Date.now(); } });
  store.log({ kind: "revert", job: j.id, agent: j.agent, worker: j.worker, text: `reverted the self-merge of ${j.branch || "the branch"}${note ? `: ${note}` : ""}` });
  score(j, "send-back");
  logFinish(j, "send-back", note);
  out(`Job ${j.id} sent back; its self-merge was reverted.`);
}

// The diff a self-merged job brought into the repo: its merge commit against
// the branch it landed on (the first parent), for the batch review prompt.
export function mergedDiff(j) {
  const c = j.status === "merged" ? j.mergeCommit : (j.mergeCommit || j.commit);
  if (!c || !/^[0-9a-f]{7,40}$/i.test(String(c))) return "";
  const d = safeGit(j.dir, ["diff", `${c}^`, c]);
  return d.status === 0 ? d.stdout : "";
}

// The files a self-merged job actually changed: the same commit pair
// mergedDiff() diffs, name-only. Feeds riskOf() for the first-review split.
export function mergedFiles(j) {
  const c = j.status === "merged" ? j.mergeCommit : (j.mergeCommit || j.commit);
  if (!c || !/^[0-9a-f]{7,40}$/i.test(String(c))) return [];
  const d = safeGit(j.dir, ["diff", "--name-only", `${c}^`, c]);
  return d.status === 0 ? d.stdout.split("\n").filter(Boolean) : [];
}

// A judged agent that can run copies and still has a copy slot free — the only
// kind allowed to take a first review (a read-only job that must never wait
// behind, or crowd out, real work). readData(), not freshData(): handOut()
// re-judges fresh itself, and a stale pick just fails there. "" when none is
// free; the caller then leaves the job on the lead's path unchanged.
function freeReviewAgent(s, dir) {
  const busy = new Set(s.jobs.filter((j) => j.agent && !j.copy && ["held", "waiting", "running"].includes(j.status)).map((j) => j.agent));
  const open = judged(readData()).filter((a) => a.available);
  const card = readScorecard(store.dir);
  const order = rankAgents(open.map((a) => a.id), card);
  for (const a of preferOrder(order.map((id) => open.find((v) => v.id === id)).filter(Boolean), card)) {
    if (busy.has(a.id) || limitOf(a.id) < 2) continue;
    if (copySlots(s, a.id, dir).length >= limitOf(a.id)) continue;
    return a.id;
  }
  return "";
}

// handOut lives in constance-handouts.mjs (the split copy of the one in
// constance.mjs); a bound dep wins when constance.mjs provides one.
const handout = (spec) => (typeof hooks.handOut === "function" ? hooks.handOut(spec) : handOut(spec));

// `batchreview`: her background review of self-merged jobs, up to five at a
// time (constance-batchreview.mjs). A routine job — riskOf() finds no
// sandbox/guard/pacing/credential/merge touch in its changed files or diff —
// first goes to a free copy agent as a read-only VERDICT review
// (constance-firstreview.mjs): the merged job remembers it as firstReviewJob,
// the review job as firstReviewOf. When that review finishes, the next run
// parses its verdict and routes it: a clean pass auto-accepts through the
// same ok path --apply uses; fail, unclear or newly-risky falls through to
// the lead's batch. Risky jobs, jobs with no free agent and jobs whose review
// is still running keep or wait on the paths below. Bare prints the batch
// prompt — every lead-bound job's id, task and diff plus the one-line reply
// contract. With --apply FILE it parses the verdict reply ("ID ok" / "ID fail:
// reason"; a missing or garbled verdict counts as a fail) and applies it: ok
// confirms the merge, fail reverts it through the same revertMerge path
// `review` uses.
export function batchReviewCmd() {
  dep("sweep")();
  const pending = batches(store.read().jobs)[0] || [];
  if (!pending.length) { out("No merged jobs are waiting for review."); return; }
  const apply = arg("--apply");
  const batch = [];
  const news = [];
  let withReview = 0;
  for (const j of pending) {
    const cur = store.read().jobs.find((k) => k.id === j.id);
    if (!cur || cur.status !== "merged") continue;
    if (cur.firstReviewJob) {
      const rj = store.read().jobs.find((k) => k.id === cur.firstReviewJob);
      if (rj && (["waiting", "running", "held"].includes(rj.status) || (rj.status === "finished" && settling(rj)))) { withReview++; continue; }
      if (rj && rj.status === "finished") {
        try {
          const v = parseVerdict(rj.summary || "");
          const r = route({ risky: riskOf(cur, mergedFiles(cur), mergedDiff(cur)).risky, verdict: v.verdict, jobStatus: "merged" });
          // The review job did its job either way: take it out of the
          // finished queue so `wait` doesn't hand it to her as new work.
          store.update((s) => { const x = s.jobs.find((k) => k.id === rj.id); if (x && x.status === "finished") { x.status = "accepted"; x.reviewedAt = Date.now(); x.reviewNote = `first review of job ${cur.id}: ${v.verdict}`; } });
          if (r === "auto-accept") {
            const note = v.reasons.join("; ") || "first review passed";
            store.log({ kind: "review", job: cur.id, agent: cur.agent, worker: cur.worker, verdict: "accept", text: `first review: ${note}` });
            markReviewed(reviewsFile(), cur.id, "ok");
            store.update((s) => { const x = s.jobs.find((k) => k.id === cur.id); if (x) { x.status = "accepted"; x.reviewNote = note; x.reviewedAt = Date.now(); } });
            score(cur, "accept");
            const nx = dep("autoNext")(cur); if (nx.trim()) news.push(nx.trim());
            news.push(`Job ${cur.id} auto-accepted on a clean first review.`);
          } else {
            batch.push(cur);
            news.push(`Job ${cur.id}'s first review came back ${v.verdict === "unclear" ? "unclear" : v.verdict}; it stays with the lead.`);
          }
        } catch (e) {
          store.log({ kind: "note", job: cur.id, text: `first review of job ${cur.id} not applied: ${e.message}` });
          batch.push(cur);
        }
        continue;
      }
      // The review job is gone or died without a verdict: the lead reviews it.
      batch.push(cur);
      continue;
    }
    const diff = mergedDiff(cur);
    if (riskOf(cur, mergedFiles(cur), diff).risky) { batch.push(cur); continue; }
    const agent = freeReviewAgent(store.read(), cur.dir);
    if (!agent) { batch.push(cur); continue; }
    try {
      const r = handout({ agent, task: reviewPrompt(cur, diff, cur.summary), files: [] });
      store.update((s) => {
        const x = s.jobs.find((k) => k.id === r.job.id); if (x) x.firstReviewOf = cur.id;
        const y = s.jobs.find((k) => k.id === cur.id); if (y && y.status === "merged") y.firstReviewJob = r.job.id;
      });
      store.log({ kind: "note", job: cur.id, agent: cur.agent, text: `Job ${cur.id} got a read-only first review from ${agent} (job ${r.job.id}${r.held ? ", held until the machine has room" : ""}); the lead sees it only if the verdict isn't a clean pass.` });
      withReview++;
      news.push(`Job ${cur.id} went to ${agent} for a first review (job ${r.job.id}).`);
    } catch (e) {
      store.log({ kind: "note", job: cur.id, text: `first review of job ${cur.id} not handed out: ${e.message}` });
      batch.push(cur);
    }
  }
  if (!batch.length) {
    out(`No merged jobs need the lead right now.${withReview ? ` ${withReview} ${withReview === 1 ? "is" : "are"} with a first reviewer.` : ""}${news.length ? " " + news.join(" ") : ""}`);
    return;
  }
  if (!apply) {
    process.stdout.write(`Batch review: ${batch.length} merged job${batch.length === 1 ? "" : "s"} waiting for review (${batch.map((j) => j.id).join(", ")})${withReview ? `; ${withReview} more ${withReview === 1 ? "is" : "are"} with a first reviewer` : ""}. Reply with one line per job — "<id> ok" or "<id> fail: <reason>" — and run: C batchreview --apply FILE\n\n`);
    out(batchPrompt(batch, { diffOf: mergedDiff }));
    return;
  }
  let text;
  try { text = fs.readFileSync(apply, "utf8"); } catch (e) { fail(`Can't read ${apply}: ${e.message}`); }
  const ids = batch.map((j) => j.id);
  const verdicts = parseVerdicts(text, ids);
  const reasons = Object.fromEntries(ids.map((id) => [id, String(verdicts[String(id)]?.reason || "")]));
  const extras = [];
  const summary = applyVerdicts(verdicts, {
    jobs: batch,
    revert: (job) => withMergeLock(() => job.mergeCommit ? revertMerge(job.dir, job.mergeCommit) : { ok: false, output: "nothing recorded to revert" }),
    markReviewed: (job, verdict) => {
      const j = store.read().jobs.find((k) => k.id === job.id) || job;
      const ok = verdict === "ok";
      const note = reasons[j.id] || (ok ? "confirmed" : "no verdict");
      store.log({ kind: "review", job: j.id, agent: j.agent, worker: j.worker, verdict: ok ? "accept" : "send-back", text: `batch review: ${note}` });
      markReviewed(reviewsFile(), j.id, verdict);
      if (ok) {
        store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "accepted"; x.reviewNote = note; x.reviewedAt = Date.now(); } });
        score(j, "accept");
        const nx = dep("autoNext")(j); if (nx.trim()) extras.push(nx.trim());
      } else {
        store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "sent back"; x.revertedAt = Date.now(); x.reviewNote = note; x.reviewedAt = Date.now(); } });
        store.log({ kind: "revert", job: j.id, agent: j.agent, worker: j.worker, text: `reverted the self-merge of ${j.branch || "the branch"} (batch review): ${note}` });
        score(j, "send-back");
      }
    },
  });
  const failed = summary.revertFailed.length ? ` ${summary.revertFailed.length} revert${summary.revertFailed.length === 1 ? "" : "s"} failed — still merged and pending: ${summary.revertFailed.join(", ")}.` : "";
  out(`Batch review applied: ${summary.ok} confirmed, ${summary.reverted} reverted.${failed}${extras.length ? " " + extras.join(" ") : ""}${news.length ? " " + news.join(" ") : ""}`);
}
