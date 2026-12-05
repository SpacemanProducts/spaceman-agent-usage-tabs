#!/usr/bin/env node
// Constance, the quarterback. The owner gives her a goal in the panel (the C button); she runs as Claude Code
// on the paid plan (Opus), plans, hands routine pieces to free agents that are under their limits, reviews
// everything that comes back, and reports. This file is both the panel's entry point and the toolbox she
// calls from her own shell:
//
//   start --dir D --goal TEXT   new goal (refused while one is active); starts the driver in the background
//   status [--brief]            JSON for the panel: goal, jobs, agents, pace, log;
//                               --brief keeps only goal, checklist, practice and the
//                               in-flight jobs (for the lead's prompts, not the panel)
//   remote                      write the phone-safe status summary to remote-status.txt (prints the path)
//   agents | pace | jobs        what she reads before every handoff
//   delegate --agent ID --task TEXT [--files a,b]   hand one task to one free agent (re-checks it first;
//                                                   no --files = read-only; in practice mode it only logs the prompt)
//   lesson TEXT                   add a short lesson to her lessons file (advice for later goals)
//   queue [--task TEXT [--files a,b] [--agent ID] | rm ID]   the ready-task queue for this project;
//                                                   no --task lists what's queued
//   signals                     recent agent-finished notifications she heard
//   wait [--timeout S]          block until a job finishes; prints the next one to review, oldest first
//   review ID accept|send-back --note TEXT        record her verdict
//   reviews                     self-merged jobs still waiting for her background review
//   check N [--note TEXT]       tick checklist item N that she did herself
//   needs-owner TEXT            the goal ends needing the owner: the goal queue stops instead of moving on
//   job ID                      one job in full (prompt, report, review, its log lines) for the panel's card
//   joblog [--format jsonl|csv] [--since ISO-DATE] [--export FILE]
//                               her per-job launch log (already redacted, never tokens):
//                               print it, or write the same text to FILE — never inside the
//                               plugin folder, where a write would reload the shell
//   goals [add --goal T --dir D [--source phone] | approve ID | rm ID | edit ID [--goal T] [--dir D] | move ID up|down|top|N | next]
//                               the owner's goal queue (the panel's GOAL QUEUE); no subcommand lists it.
//                               --source phone marks the goal needsApproval: it never starts until "goals approve ID"
//   note TEXT                   a line in the owner's log
//   takeover ID                 "Give it to Opus": stop job ID's worker and let Opus (claude) finish it in
//                               the same folder, with the partial diff and the last 50 log lines
//   goals pause | goals resume  the owner's queue pause: the current goal runs on, no queued goal starts
//   stop                        halt everything at once (her, every job)
//   recover                     panel load: restart the driver if a goal is active and it isn't running
//   route STEP                  which model her STEP runs on, as JSON (constance-route.mjs)
//   batchreview [--apply FILE]  review up to 5 self-merged jobs in one pass; --apply
//                               parses a verdict reply and confirms/reverts each
//   split [--goal TEXT] [--dir D]   autosplit a goal into delegate-ready jobs, as JSON
//   spec KIND --what ... --files ... --accept ...   fill a job-spec template, as text
//   drive                       (internal) the background loop that runs her and paces her
//   doctor [--json]             agent setup check: installed, signed in, limits readable,
//                               plan, models, sandbox — plain words with a fix per failure;
//                               the text report ends with the Claude login monitor's last 7 days
//                               (bin/claude-login-log.mjs: stale/expired readings, renewal attempts)
//   handoff [decide|problem|solved N|next TEXT|--all]   her handoff memory (.constance/handoff.md)
//   handoff run start --cmd CMD | add --pid PID --exit FILE | read N
//                               track a long background command (pid + exit file) in the handoff
//   uninstall [--reset|--uninstall] [--yes]
//                               dry-run plan of the plugin/Constance state that would go
//                               (--reset keeps settings and meter data; --uninstall takes
//                               the whole plugin state dir); --yes really removes
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { kiloPaidVerdict, reviewText } from "./constance-agents.mjs";
import { readMachine, PUBLISHED_MAX } from "./constance-ramp.mjs";
import { reviewQueue, inHand, openStore, stateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir, sharedDir } from "./constance-instances.mjs";
import { claimForGoal, releaseForGoal } from "./constance-goalclaim.mjs";
import { tellOwner } from "./constance-tellowner.mjs";
import { addLesson } from "./constance-lessons.mjs";
import { checkRun, restoreRun } from "./constance-guard.mjs";
import { noteClean, noteViolation } from "./constance-strikes.mjs";
import { readScorecard } from "./constance-scorecard.mjs";
import { NotifyParser, handleNotification, recentSignals, recordSignal, jobFinishSignal, logSaysFinished } from "./constance-notify.mjs";
import { peekNext, finishTask, queueView, addTask } from "./constance-queue.mjs";
import { dropWorktree, worktreeRoot } from "./constance-worktree.mjs";
import { safeGit } from "./constance-git.mjs";
import { suiteLaunch } from "./constance-sandbox.mjs";
import { tokenMeter, matchJobs } from "./constance-tokens.mjs";
import { parseItems, parseItemArg, checklist } from "./constance-checklist.mjs";
import { goalRecord } from "./constance-board.mjs";
import { readGoalQueue, addGoal, approveGoal, removeGoal, editGoal, moveGoal, takeNext, resumeQueue, holdQueue, releaseQueue } from "./constance-goalqueue.mjs";
import { bestReturnLesson } from "./constance-leverage.mjs";
import { recordOutcomes } from "./constance-outcomes.mjs";
import { keepTokens, leverageView, bindStatusDeps, status, statusBrief } from "./constance-statusview.mjs";
import { checkStuck, takeoverCmd, bindStuckRunDeps } from "./constance-stuckrun.mjs";
import { finishJob, recordFalseAlarm } from "./constance-stuck.mjs";
import { detectRefusal } from "./constance-refusal.mjs";
import { pauseAgent } from "./constance-pauses.mjs";
import { failReason, noteFailure, noteSuccess } from "./constance-failstreak.mjs";
import { noWorkersLine } from "./constance-noworkers.mjs";
import { judgeResult } from "./agy-headless.mjs";
import { refreshModels } from "./refresh-models.mjs";
import { coversPath, commitForJob, maybeSelfMerge, landingRearmDue, runSelfMerge, review, batchReviewCmd, bindLandingDeps, withMergeLock, reviewsFile, score } from "./constance-landing.mjs";
import { autoRetry, copyRoom, copySlotsEverywhere, delegate, excludeDoneFiles, expireStale, fillSlots, handOut, markRefillTaken, releaseHeld } from "./constance-handouts.mjs";
import { exportLog } from "./constance-joblog.mjs";
import { recordCrash, readCrashes, shouldRestart, crashLine } from "./constance-drivercrash.mjs";
import { readKeepGoing } from "./constance-pace.mjs";
import { runFullSuiteDue } from "./constance-autolandrun.mjs";
import { runSuite, testCommands, revertMerge, markReviewed } from "./constance-selfmerge.mjs";
import { SELF, HERE, ENV, STATE, store, sleep, arg, out, fail, writeAtomic, alive, killGroup, cliOf, readData, freshData, judged, brainNow, brainCli, limitOf, practiceMode, runDir, jobDoneDir, jobDoneFile, dropJobTmp, tailFile, asAccepted, historyFile, readHistory, readSettings } from "./constance-ctx.mjs";
import { startRun, addRun, markRead } from "./constance-bgruns.mjs";
import { memoryOf, addDecision, addProblem, solveProblem, addNext, openStep, renderHandoff, handoffFile, writeHandoff } from "./constance-handoff.mjs";
import { insidePluginsDir } from "./scratch-root.mjs";

// constance-atomic.test.mjs imports this file for writeAtomic/alive.
export { writeAtomic, alive };
// statusPayload()'s pieces that stayed here (sweep, fillSlots, copiesView).
bindStatusDeps({ sweep, fillSlots, copiesView });
bindStuckRunDeps({ sweep });
bindLandingDeps({ sweep, autoNext });

// ---------------------------------------------------------------- jobs
// Bring statuses up to date: a done file means finished; a process that ended without one is finished too
// (with a note), so it still gets reviewed.
// A done file that won't parse is given this long (by its last write) to be
// finished by its agent before the sweep believes it: agents write the file in
// more than one write, and a read between them must not end a healthy job.
const DONE_FILE_STALE_MS = 10e3;

// `fill: false` skips the trailing fillSlots() handout pass: a status read
// (status --brief) must never launch agents — with no data.json that pass runs
// the collector synchronously (~40 s) before it can judge anyone.
function sweep({ fill = true } = {}) {
  const signals = [];
  const changed = store.update((s) => {
    const changed = [];
    for (const j of s.jobs) {
      if (j.status !== "running") {
        // A self-merge runs in a detached process (selfMerging); if it died
        // mid-run the flag is stuck, so clear it and let the review take the job.
        // No pid yet means the spawn is still under way: give it 30 s.
        const gone = j.selfMergePid ? !alive(j.selfMergePid, "selfmerge") : Date.now() - (j.selfMergeAt || 0) > 30000;
        if (j.selfMerging && gone) { delete j.selfMerging; delete j.selfMergePid; delete j.selfMergeAt; }
        continue;
      }
      // A running record with no dir, worktree or tmp has nowhere a done file
      // could be: jobDoneFile() throws on it, so treat the file as missing.
      const f = (() => { try { return jobDoneFile(j); } catch { return ""; } })();
      let done = null, source = "";
      // A done file that exists but doesn't parse may just be caught mid-write:
      // it only counts once the agent is gone AND the file has sat unparseable
      // for DONE_FILE_STALE_MS, so a healthy run is never finished on a torn read.
      let awaitingDone = false;
      try { done = JSON.parse(fs.readFileSync(f, "utf8")); j.finishedAt = Date.now(); source = "done-file"; }
      catch {
        if (fs.existsSync(f)) {
          let age = Infinity;
          try { age = Date.now() - fs.statSync(f).mtimeMs; } catch {}
          if (!alive(j.pid, cliOf(j)) && age > DONE_FILE_STALE_MS) { done = { summary: "(done file was not valid JSON)", commit: "" }; j.finishedAt = Date.now(); source = "done-file"; }
          else awaitingDone = true;
        }
      }
      if (!done && !awaitingDone && !alive(j.pid, cliOf(j))) { done = { summary: j.summaryNote ? `(${j.summaryNote}; the worker had been stopped)` : "(the agent exited without writing its done file)", commit: "" }; j.finishedAt = Date.now(); source = "exit"; }
      // A worker can't commit, so its done file's "commit" is only what it claimed
      // (kept as reportedCommit); the job's commit is the one commitForJob makes.
      // `tests` is the worker's own claim, shown on its card only: it is never a
      // self-merge signal (that is the sandboxed suite's job).
      if (done) {
        const wasStuck = !!j.stuck;
        finishJob(j, { now: j.finishedAt, doneFile: source === "done-file" });
        if (wasStuck) recordFalseAlarm(j);
        j.settling = Date.now(); j.summary = reviewText(j.agent, String(done.summary || "")); j.reportedCommit = String(done.commit || ""); j.commit = ""; if (done.tests !== undefined) j.tests = done.tests; changed.push(j); signals.push({ j, source });
      }
      // Still running, but its own log says it finished: record the signal
      // (deduped in notify.jsonl) without touching its status.
      else if (j.log && logSaysFinished(tailFile(j.log))) signals.push({ j, source: "log" });
    }
    return changed;
  });
  // `settling` (set with "finished" above) keeps the job out of `wait` until
  // the guard and the self-merge decision are done; maybeSelfMerge swaps it
  // for selfMerging in one update, and it is cleared here otherwise.
  for (const j of changed) {
    try {
      // A kilo run that billed fails on the spot: no guard, commit, retry or self-merge.
      if (kiloPaidFail(j)) { countFailure(j, failReason("free-model")); dropJobTmp(j); continue; }
      const agy = agyJudgeFail(j);
      if (agy) { countFailure(j, failReason("judge", agy.why)); dropJobTmp(j); continue; }
      // The guard runs first: a refused run may still have changed files.
      guardFinished(j);
      // A refusal pauses the agent by itself; it neither counts nor clears a streak.
      if (refusalFail(j)) { dropJobTmp(j); continue; }
      countOutcome(j, j.agent === "antigravity");
      commitForJob(j); dropJobTmp(j); autoRetry(j); maybeSelfMerge(j);
    }
    // A finished run's own log is the freshest evidence its agent's live model
    // list went stale (the worker was handed a model the CLI rejected), so the
    // last 64 KB goes to refreshModels(), which refetches only when the report
    // says so or a catalog removal date passed. It sits in the finally so every
    // finished job — including the early-continue failures above — gets it,
    // and refreshFinishedModels swallows every error: it can never break the
    // sweep or skip the guard, which already ran inside the try.
    finally { refreshFinishedModels(j); store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) delete x.settling; }); }
  }
  // Whoever's sweep sees the finish logs the return — status polls can beat `wait` to it.
  for (const j of changed) store.log({ kind: "returned", job: j.id, agent: j.agent, worker: j.worker, account: j.account?.label || "", text: j.summary + (j.commit ? ` (commit ${j.commit.slice(0, 9)})` : "") });
  for (const { j, source } of signals) recordSignal(store.dir, jobFinishSignal(j, { source, runDir: jobDoneDir(j) }));
  // A landing re-armed after the branch kept moving tries again here once its
  // cooldown passes: `changed` above only ever holds newly finished jobs.
  for (const j of store.read().jobs) if (j.status === "finished" && landingRearmDue(j)) maybeSelfMerge(j);
  maybeFullSuite();
  checkStuck();
  if (fill) fillSlots();
  return changed;
}

// Repeated failures (bin/constance-failstreak.mjs): every finished job counts
// toward its agent's same-reason streak or clears it. A guard violation or an
// A guard violation is a failure; a done file with a clean guard is a success
// (for antigravity a passed log judge is enough: its log is the truth). An
// exit without a done file goes to review as usual and neither counts nor
// clears. Errors are swallowed: the count can never break the sweep.
function countFailure(j, reason) {
  try {
    const r = noteFailure(store.dir, j.agent, reason);
    if (r.paused) store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `${j.agent} paused: ${r.count} jobs in a row ${reason.text}. No more jobs go to it until the pause ends or a job succeeds.` });
  } catch {}
}
function countOutcome(j, judgedOk = false) {
  try {
    const x = store.read().jobs.find((k) => k.id === j.id) || j;
    if (x.guardViolation && x.guardViolation.length) return countFailure(j, failReason("guard"));
    if (x.doneSource === "done-file" || judgedOk) noteSuccess(store.dir, j.agent);
  } catch {}
}

// Hand one finished job's log tail to refresh-models.mjs: it forces a live
// model-list refetch only when the report says the agent rejected the model it
// was given, or a catalog removal date passed since the cached fetch. Agents
// without a live list (and jobs with no log) return immediately. Every failure
// is swallowed — a model refresh is a nicety, never a reason to break a sweep.
function refreshFinishedModels(j) {
  try { refreshModels(j.agent, { report: tailFile(j.log, 65536), env: ENV }); }
  catch {}
}

// ---------------------------------------------------------------- full-suite watchdog
// Every FULL_SUITE_EVERY landings the project's whole suite runs once, in a
// detached `fullsuite` process — the same shape as spawnSelfMerge: sweep only
// does the cheap checks and spawns, the suite itself is never awaited here
// and never runs under the merge lock. fullsuite.json in her state dir is the
// small marker: `counted` is the mergedAt watermark already fed to the cadence
// counter (`at`, on markers written before it existed), `at` the watermark of
// landings whose suite verdict is settled, `pid` the running check's. A sweep
// spawns only when a merged job is newer than `counted` and no check is alive;
// the child recounts, feeds due() and claims fullsuite.lock so two sweeps
// can't start two suites.
const fullSuiteMarkerFile = () => path.join(store.dir, "fullsuite.json");
const fullSuiteLockFile = () => path.join(store.dir, "fullsuite.lock");
// runSuite's own timeout is 45 min per command; past this a lock is stale.
const FULL_SUITE_STALE_MS = 90 * 60e3;

const readFullSuiteMarker = () => {
  try { const m = JSON.parse(fs.readFileSync(fullSuiteMarkerFile(), "utf8")); return m && typeof m === "object" ? m : {}; } catch { return {}; }
};

// Merged jobs newer than the watermark, oldest first (culprit() bisects in that
// order). mergedAt is the landing time constance-landing stamps.
const fullSuiteLandings = (at) => store.read().jobs
  .filter((j) => j.status === "merged" && (j.mergedAt || 0) > at)
  .map((j) => ({ jobId: j.id, mergeCommit: j.mergeCommit || j.commit || "", dir: j.dir || "", mergedAt: j.mergedAt || 0 }))
  .sort((a, b) => a.mergedAt - b.mergedAt);

function maybeFullSuite() {
  try {
    const m = readFullSuiteMarker();
    if (alive(m.pid, "fullsuite")) return;
    const counted = Number.isFinite(Number(m.counted)) ? Number(m.counted) : (Number(m.at) || 0);
    if (!fullSuiteLandings(counted).length) return;
    let fd = null;
    try { fd = fs.openSync(path.join(store.dir, "fullsuite.log"), "a"); } catch {}
    try {
      const child = spawn(process.execPath, [SELF, "fullsuite"], { detached: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"], env: ENV });
      child.unref();
      // Record the pid at once so the next sweep doesn't spawn a twin while
      // the child is still starting; both watermarks stay put — the child moves them.
      writeAtomic(fullSuiteMarkerFile(), `${JSON.stringify({ at: Number(m.at) || 0, counted, pid: child.pid })}\n`);
    } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
  } catch (e) {
    store.log({ kind: "note", text: `full-suite check could not start: ${e.message}` });
  }
}

// The detached half: `node constance.mjs fullsuite`. Claims fullsuite.lock
// exclusively (a fresh lock means a check is already running; a stale one is
// taken over), feeds the landings newer than `counted` to runFullSuiteDue —
// whose deps.landings is every landing since `at`, the last settled batch, so
// culprit() bisects the whole un-settled window — runs the sandboxed suite
// (runSuite's launch is suiteLaunch: no network, no bus, fake HOME), and only
// then moves `at` forward: on a green run, or on a red run whose culprit
// merge was reverted on the host the same way a send-back reverts it. A red
// run that can't be settled leaves `at` where it was, so its landings are
// still in the next bisect; `counted` always advances because due() already
// counted them.
async function fullSuiteRun() {
  const lock = fullSuiteLockFile();
  const claim = () => {
    const take = () => { const fd = fs.openSync(lock, "wx"); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); };
    try { take(); return true; }
    catch {
      let age = Infinity;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch {}
      if (age < FULL_SUITE_STALE_MS) return false;
      try { fs.unlinkSync(lock); take(); return true; } catch { return false; }
    }
  };
  if (!claim()) return out("a full-suite check is already running");
  try {
    const m = readFullSuiteMarker();
    const settledAt = Number(m.at) || 0;
    const countedAt = Number.isFinite(Number(m.counted)) ? Number(m.counted) : settledAt;
    const pending = fullSuiteLandings(settledAt);
    const fresh = fullSuiteLandings(countedAt);
    if (!fresh.length) return out("no new landings");
    // Both lists end at the same newest landing; anything merged while the
    // suite runs stays past both watermarks for the next check.
    const newest = (pending.length ? pending[pending.length - 1] : fresh[fresh.length - 1]).mergedAt;
    const advance = (settled) => writeAtomic(fullSuiteMarkerFile(), `${JSON.stringify({ at: settled ? newest : settledAt, counted: newest, pid: process.pid })}\n`);
    const repo = [...pending].reverse().find((l) => l.dir)?.dir || store.read().goal?.dir || "";
    if (!repo) {
      store.log({ kind: "note", text: "Full-suite check skipped: the recent landings have no project dir." });
      advance(true);
      return out("no project dir");
    }
    const commands = testCommands(repo);
    if (!commands.length) {
      // Landings on a repo with no test command don't count toward the
      // cadence — there is no suite to run — and can never be blamed, so
      // they settle like before.
      store.log({ kind: "note", text: `Full-suite check skipped: ${repo} has no test command.` });
      advance(true);
      return out("no test command");
    }
    // culprit()'s per-commit runner: the same sandboxed suite on a throwaway
    // detached worktree at that commit — created and removed with safeGit
    // under the worktree temp root (never the home folder, and never /tmp
    // itself, which the suite box replaces).
    fs.mkdirSync(worktreeRoot(), { recursive: true });
    const runTestsAt = async (commit) => {
      const base = fs.mkdtempSync(path.join(worktreeRoot(), "fullsuite-"));
      const wt = path.join(base, "wt");
      try {
        safeGit(repo, ["worktree", "prune"]);
        const add = safeGit(repo, ["worktree", "add", "--detach", wt, String(commit)]);
        if (add.status !== 0) return { ok: false, failing: null, tail: `${add.stderr || add.stdout || "git worktree add failed"}`.trim().slice(-2000) };
        try {
          const s = runSuite(wt, { commands, env: ENV, launch: suiteLaunch });
          return { ok: s.ok === true, failing: Array.isArray(s.failed) && s.failed.length ? String(s.failed[0]) : null, tail: String(s.output || "").slice(-4000) };
        } finally {
          dropWorktree(repo, wt);
        }
      } catch (e) {
        return { ok: false, failing: null, tail: String(e?.message || e).slice(-2000) };
      } finally {
        try { fs.rmSync(base, { recursive: true, force: true }); } catch {}
      }
    };
    let r = null;
    try {
      const force = process.argv.includes("--force") || process.env.CONSTANCE_FULLSUITE_FORCE === "1";
      r = await runFullSuiteDue({
        stateDir: store.dir,
        force,
        landedSinceLastRun: fresh.length,
        runFullSuite: () => runSuite(repo, { commands, env: ENV }),
        landings: pending.map(({ jobId, mergeCommit }) => ({ jobId, mergeCommit })),
        runTestsAt,
      });
    } catch (e) {
      store.log({ kind: "note", text: `Full-suite check failed: ${e.message}` });
    }
    if (r && r.ok === false) store.log({ kind: "note", text: `Full suite red: ${r.log || r.error || "see landsuite.json"}` });
    else if (r) store.log({ kind: "note", text: "Full suite green." });
    // A red run that named its culprit merge gets the send-back treatment on
    // the host: revertMerge under the merge lock, the job marked sent back
    // with the reason on its reviewNote, and its pending self-review closed
    // as "reverted" so it is never confirmed later. Only a landed revert (or
    // a green run) settles `at`; `counted` always moves — due() counted these
    // landings already.
    let settled = !!(r && r.ok === true);
    if (r && r.ok === false && r.revert) {
      const job = store.read().jobs.find((x) => x.id === r.flag || String(x.id) === String(r.flag));
      const rv = withMergeLock(() => revertMerge(job?.dir || repo, r.revert), { waitMs: 90e3, pollMs: 200 });
      if (rv.ok) {
        settled = true;
        const why = String(r.log || "").split("\n")[0].trim();
        const note = `Full suite red: reverted merge ${r.revert} of job ${r.flag}${why ? ` — ${why}` : ""}`;
        try { markReviewed(reviewsFile(), r.flag, "reverted"); } catch {}
        store.update((s) => { const x = s.jobs.find((k) => k.id === r.flag || String(k.id) === String(r.flag)); if (x) { x.status = "sent back"; x.revertedAt = Date.now(); x.reviewNote = note; x.reviewedAt = Date.now(); } });
        store.log({ kind: "note", job: r.flag, agent: job?.agent, worker: job?.worker, text: note });
        if (job) { try { score(job, "send-back"); } catch {} }
      } else {
        store.log({ kind: "note", text: `Full suite red: reverting merge ${String(r.revert).slice(0, 12)} of job ${r.flag} failed: ${(rv.output || "").trim().slice(-300)}` });
      }
    }
    advance(settled);
    out(r ? JSON.stringify(r) : "not due");
  } finally {
    try { fs.unlinkSync(lock); } catch {}
  }
}

// A finished kilo job's own --format json stream is its log: kiloPaidVerdict
// fails it when the run shows a paid model or any cost > 0 (kilo bills per
// token, so this is checked before the guard and self-merge ever see it).
// Returns the verdict, or null when the job isn't kilo or came back clean.
function kiloPaidFail(j) {
  if (j.agent !== "kilo") return null;
  let text = "";
  try { text = fs.readFileSync(j.log, "utf8"); } catch { text = tailFile(j.log, 65536); }
  const v = kiloPaidVerdict(text);
  if (!v) return null;
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x && x.status === "finished") { x.status = "failed"; x.reviewNote = v.note; } });
  store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id} failed: ${v.note}` });
  return v;
}

// Every finished antigravity job gets its job log judged like the driver's
// brain runs (judgeResult in agy-headless.mjs), done file or not: the done
// file is the worker's own claim, so the log is still the truth — a denied
// approval can exit 0 with a non-ok JSON status, and a run that wrote a done
// file after a failed result still fails. stdout and stderr share the job
// log's fd, so it is passed merged:true (text outside the last JSON object
// still feeds the denial/wall checks). Worker jobs never record an exit
// code (the launcher detaches), so 0 is passed and the verdict rests on the
// JSON status field and the denial/wall lines in the log, never on the exit
// code. A failed
// verdict marks the job failed with the judge's reason even when a done file
// exists, and reported token counts are kept on the job for the token meter.
// Returns the verdict, or null when the job isn't an antigravity job.
function agyJudgeFail(j) {
  if (j.agent !== "antigravity") return null;
  let text = "";
  try { text = fs.readFileSync(j.log, "utf8"); } catch { text = tailFile(j.log, 65536); }
  const code = Number.isFinite(j.exitCode) ? j.exitCode : Number.isFinite(j.code) ? j.code : 0;
  const judged = judgeResult({ code, stdout: text, merged: true });
  const t = judged.tokens;
  const n = t && (Number.isFinite(t.total) ? t.total : Number.isFinite(t.input) && Number.isFinite(t.output) ? t.input + t.output : null);
  if (n !== null) store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) x.tokens = { ...(x.tokens || {}), n, at: Date.now() }; });
  if (judged.ok) return null;
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x && x.status === "finished") { x.status = "failed"; x.reviewNote = judged.why; } });
  store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id} failed: ${judged.why}` });
  return judged;
}

// A job that just finished without a done file (or failed outright) may have
// hit a wall the agent itself reported — a paywall, an exhausted quota, a
// rate limit. detectRefusal reads the log tail (a done file or a clean exit
// is never a refusal); on a hit the job is marked refused — not finished, so
// it is never reviewed, sent back or retried, and its files are free for a
// new job — the agent is paused until the wall's stated reset (default 30
// min), the job's work goes back on the ready queue once (agent-less, so
// judge() picks a different agent), and one calm line goes in the log.
function refusalFail(j) {
  const hit = detectRefusal(j.agent, tailFile(j.log, 65536), {
    exitCode: Number.isFinite(j.exitCode) ? j.exitCode : Number.isFinite(j.code) ? j.code : null,
    doneFile: j.doneSource === "done-file",
  });
  if (!hit) return null;
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x && (x.status === "finished" || x.status === "failed")) { x.status = "refused"; x.refusal = { kind: hit.kind, reason: hit.reason, until: hit.until }; } });
  pauseAgent(store.dir, j.agent, { reason: hit.reason, kind: hit.kind, until: hit.until });
  // The refused job's work goes back on the ready queue once, with no agent
  // pin: judge() already skips the paused agent, so another one picks it up.
  let back = "";
  const cur = store.read().jobs.find((k) => k.id === j.id);
  if (cur && !cur.requeued && cur.task && cur.dir) {
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) x.requeued = true; });
    try {
      addTask(cur.dir, { task: cur.task, files: cur.files || [], items: cur.items || [], title: cur.title || "", goal: store.read().goal?.id || cur.goal || "" }, store.dir);
      back = "; its work is back on the queue";
    } catch (e) {
      store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id} refused: its work could not go back on the queue: ${e.message}` });
    }
  }
  store.log({ kind: "note", job: j.id, agent: j.agent, worker: j.worker, text: `Job ${j.id} refused: ${hit.reason}${back}` });
  return hit;
}

// After a delegated run ends, check it stayed inside its guardrails: only its
// allowed files changed, and the home/projects lists match the pre-run
// snapshot. A violation reverts the run's bad commits (nothing is ever deleted or
// moved), reports the rest, logs a lesson, counts a
// strike (smaller tasks from then on) and marks the job so her review sees it.
// Home/projects-only differences are notices: logged, never a strike.
function guardFinished(j) {
  if (!j.guardBefore || j.guardChecked) return;
  const dir = runDir(j);
  const hasWorktree = (k) => !!(k.worktree || k.branch);
  // Workers can't commit (their git data is read-only), so nothing committed
  // since the snapshot is this job's: the guard judges what the run left in the
  // tree, and a copy's worktree is also checked for commits nobody should have
  // made there. Nothing is ever reverted here — the only commit a job gets is
  // the one Constance makes for it afterwards (commitForJob), from its list.
  const res = checkRun({ dir, files: j.files || [], commit: "", before: j.guardBefore, env: ENV, ownTree: hasWorktree(j) });
  store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) x.guardChecked = true; });
  // Concurrent jobs share the folder: a dirty path another overlapping job may
  // edit is that job's, never this one's violation. A copy is never excused.
  const jStart = j.startedAt || 0, jEnd = j.finishedAt || Date.now();
  const others = hasWorktree(j) ? [] : store.read().jobs.filter((k) => k.id !== j.id && k.startedAt && runDir(k) === dir &&
    !hasWorktree(k) && k.startedAt <= jEnd && jStart <= (k.finishedAt || Infinity));
  const excusedPaths = new Set();
  for (const p of res.badPaths || []) if (others.some((k) => coversPath(k.files || [], p))) excusedPaths.add(p);
  const badPaths = (res.badPaths || []).filter((p) => !excusedPaths.has(p));
  const violations = [...res.violations.filter((v) => !v.startsWith("changed files outside its list"))];
  if (badPaths.length) violations.push(`changed files outside its list: ${badPaths.join(", ")}`);
  if ((res.notices || []).length) store.log({ kind: "guard-notice", job: j.id, agent: j.agent, text: res.notices.join("; ") });
  if (!violations.length) {
    // A clean pass counts toward expiring the agent's strikes (20 in a row).
    let recent = [];
    try { recent = readScorecard(store.dir).agents?.[j.agent]?.recent || []; } catch {}
    let expired = false;
    store.update((s) => { const g = s.guards?.[j.agent]; if (g) expired = noteClean(g, recent); });
    if (expired) store.log({ kind: "guard", job: j.id, agent: j.agent, text: `${j.agent} had 20 clean jobs in a row: its guardrail strikes expired.` });
    return;
  }
  const did = restoreRun({ dir, badPaths, addedProjects: res.addedProjects || [],
    addedHome: res.addedHome || [], removedHome: res.removedHome || [], removedProjects: res.removedProjects || [] });
  const lesson = `${j.agent} broke a guardrail on job ${j.id}: ${violations.join("; ")}.`;
  addLesson(lesson, store.dir);
  store.update((s) => {
    const x = s.jobs.find((k) => k.id === j.id);
    if (x) { x.guardViolation = violations; x.guardBadPaths = badPaths; }
    const g = (s.guards ||= {})[j.agent] ||= { strikes: 0, violations: [] };
    g.strikes += 1; noteViolation(g); g.violations.push({ job: j.id, at: Date.now(), what: violations });
  });
  store.log({ kind: "guard", job: j.id, agent: j.agent, text: `${violations.join("; ")}. ${did.join("; ") || "Nothing was reverted."} Lesson logged; ${j.agent} gets smaller tasks now.` });
}

// Per agent that can run copies: the limit, how many are running and held, and
// why the held ones wait. For the panel and `jobs`.
function copiesView(s) {
  const machine = readMachine();
  return Object.keys(PUBLISHED_MAX).map((agent) => {
    const mine = s.jobs.filter((j) => j.agent === agent && j.copy && j.goal === s.goal?.id);
    const held = mine.filter((j) => j.status === "held");
    return { agent, limit: limitOf(agent), running: mine.filter((j) => j.status === "running" || j.status === "waiting").length,
      held: held.length, heldReason: held.length ? held.sort((a, b) => a.id - b.id)[0].heldReason || copyRoom(s, agent, machine).reason : "" };
  });
}

// After a job is accepted, the next queued task for its project goes to the
// same agent right away — that's the point of the ready queue. A refusal (the
// agent hit a limit, files conflict) leaves the task queued and says why.
function autoNext(j) {
  const g = store.read().goal;
  if (!g || g.status !== "running" || g.dir !== j.dir) return "";
  expireStale(j.dir, g.id);
  const item = peekNext(j.dir, store.dir, g.id);
  if (!item) return "";
  // An agent-less task goes to the first copy agent with a free copy slot and
  // a clean bill from judge() — the same pick fillSlots makes — instead of
  // always landing on the agent whose job was just accepted. When no copy
  // agent can take it (full or unavailable), the old fallback stands: this
  // runs once per accept, so it can't wait for the next sweep the way
  // fillSlots can.
  let agent = item.agent;
  if (!agent) {
    const s = store.read();
    const ok = new Set(judged(freshData()).filter((a) => a.available).map((a) => a.id));
    agent = Object.keys(PUBLISHED_MAX).find((a) => ok.has(a) && Math.max(0, limitOf(a) - copySlotsEverywhere(s, a, j.dir).length) > 0) || j.agent;
  }
  try {
    const r = handOut({ agent, task: item.task, files: item.files || [], preferCopy: agent === j.agent ? j.copy || 0 : 0, items: parseItemArg(item.items || []), title: item.title || "" });
    finishTask(j.dir, item.id, r.job.id, store.dir);
    markRefillTaken(j.dir, item.id, r.job.id);
    store.log({ kind: "note", text: `Ready queue: "${item.task.slice(0, 80)}" went to ${agent} automatically as job ${r.job.id}.` });
    return r.practice
      ? ` Next queued task logged for ${agent} (practice).`
      : r.held ? ` Next queued task is job ${r.job.id} for ${agent}, held until the machine has room (${r.job.heldReason}).`
      : ` Next queued task went to ${agent} as job ${r.job.id}.`;
  } catch (e) {
    store.log({ kind: "note", text: `Ready queue: "${item.task.slice(0, 80)}" stays queued — ${e.message}` });
    return ` Next queued task stays queued: ${e.message}`;
  }
}

// What `wait` reports as still working: running jobs plus finished ones whose
// self-merge is still running in the background.
const busyJobs = (s) => s.jobs.filter((j) => j.status === "running" || inHand(j))
  .map((j) => ({ id: j.id, agent: j.agent, worker: j.worker || null, ...(j.selfMerging ? { selfMerging: true } : {}) }));

async function waitJob() {
  const { reviewPacket } = await import("./constance-driverloop.mjs");
  const until = Date.now() + Math.min(560, Number(arg("--timeout", "100")) || 100) * 1000;
  for (;;) {
    sweep();
    releaseHeld();
    const s = store.read();
    // Finished jobs and self-merged ones waiting for their background review,
    // oldest finish first. A job still self-merging is not hers to review yet.
    const next = [...reviewQueue(s.jobs).filter((j) => !inHand(j)), ...s.jobs.filter((j) => j.status === "merged" && !inHand(j))]
      .sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0) || a.id - b.id)[0];
    if (next) {
      return out({ review: { ...reviewPacket(next, s), queue: queueView(next.dir, store.dir, s.goal?.id || "") }, stillRunning: busyJobs(s), signals: recentSignals(store.dir, 6),
        next: "Review it now: read its report and check it against the goal; read the full diff yourself only when the change is risky or the report doesn't add up. Compare it with any earlier job listed under checkAgainst. Fix small problems yourself or send it back with a new delegate. Then `review " + next.id + " accept|send-back --note ...`." });
    }
    const held = s.jobs.filter((j) => j.status === "held").map((j) => ({ id: j.id, agent: j.agent, worker: j.worker || null, heldReason: j.heldReason || "" }));
    if (!s.jobs.some((j) => j.status === "running" || j.status === "waiting" || inHand(j)) && !held.length) return out({ review: null, stillRunning: [], next: "No jobs are running." });
    if (s.goal?.status === "stopped") return out({ review: null, next: "Stopped by the owner. End now." });
    if (Date.now() > until) return out({ review: null, stillRunning: busyJobs(s), held,
      next: held.length ? `Still running; ${held.length} held cop${held.length === 1 ? "y starts" : "ies start"} by itself when the machine has room. Call \`wait\` again.` : "Still running; call `wait` again." });
    await sleep(5000);
  }
}

// ---------------------------------------------------------------- the handoff file
// <project>/.constance/handoff.md is rendered from the goal (its `handoff`
// memory in jobs.json) and the job list, and only ever written here. A file that
// changed since the last write was edited by someone else: it is rewritten from
// her records and the owner is told once per goal.
const agentName = () => {
  const names = Object.fromEntries((readData().agents || []).filter((a) => a.name).map((a) => [a.id, a.name]));
  return (id) => names[id] || (id ? id[0].toUpperCase() + id.slice(1) : id);
};
function renderHandoffNow() {
  const s = store.read(), g = s.goal;
  if (!g || !g.dir) return null;
  const { file, inProject } = handoffFile(g.dir, store.dir, ENV);
  const mem = memoryOf(g);
  const live = openStep(mem) && alive(g.brainPid, brainCli(g.brainId)) ? openStep(mem).n : 0;
  const text = renderHandoff({ goal: g, jobs: s.jobs, items: checklist(g, asAccepted(s.jobs)).items, name: agentName(), practice: practiceMode(), liveStep: live });
  let prev = ""; try { prev = fs.readFileSync(file, "utf8"); } catch {}
  if (prev === text) return { file, text, inProject };
  if (inProject) { try { fs.mkdirSync(path.dirname(file), { recursive: true }); excludeDoneFiles(g.dir); } catch {} }
  const w = writeHandoff(file, text, mem.sha);
  store.update((x) => { if (x.goal && x.goal.id === g.id) { x.goal.handoff = { ...memoryOf(x.goal), sha: w.sha }; if (w.tampered) x.goal.handoffTampered = (x.goal.handoffTampered || 0) + 1; } });
  if (w.tampered && !g.handoffTampered) store.log({ kind: "note", text: `${file} was changed outside the controller; it was rewritten from her records (nothing in it is lost).` });
  return { file, text, inProject };
}
// Change the goal's handoff memory under the store's lock, then re-render the file.
function withMemory(fn) {
  const r = store.update((s) => {
    if (!s.goal || !["running", "paused"].includes(s.goal.status)) return { none: true };
    const mem = memoryOf(s.goal);
    const out = fn(mem);
    s.goal.handoff = mem;
    return { out };
  });
  if (r.none) fail("No goal is running, so there is no handoff to change.");
  try { renderHandoffNow(); } catch (e) { try { store.log({ kind: "note", text: `handoff render failed: ${e.message}` }); } catch {} }
  return r.out;
}
// Long background commands she tracks in the handoff (constance-bgruns.mjs):
//   handoff run start --cmd "CMD" [--label TEXT]   start it detached, record pid + exit file
//   handoff run add --pid PID --exit FILE [--log FILE] [--cmd CMD] [--label TEXT]   track one already started
//   handoff run read N[,M]                          mark finished runs as read (exit code seen)
// Each step's handoff shows every run's state, so a finished one is never missed.
function handoffRun() {
  const act = process.argv[4] || "";
  if (act === "start") {
    const cmd = arg("--cmd");
    if (!cmd) throw new Error("Usage: handoff run start --cmd \"CMD\" [--label TEXT]");
    const g = store.read().goal;
    if (!g || !["running", "paused"].includes(g.status)) throw new Error("No goal is running, so there is no handoff to change.");
    const r = startRun({ cmd, dir: g.dir || process.cwd(), runsDir: path.join(store.dir, "runs"), label: arg("--label") });
    const n = withMemory((m) => addRun(m, r));
    return out(`run R${n} started: pid ${r.pid}, exit file ${r.exitFile}, log ${r.logFile}`);
  }
  if (act === "add") {
    const pid = Number(arg("--pid"));
    const n = withMemory((m) => addRun(m, { pid, exitFile: arg("--exit"), logFile: arg("--log"), cmd: arg("--cmd"), label: arg("--label") }));
    return out(`run R${n} tracked`);
  }
  if (act === "read") {
    const ns = String(process.argv[5] || "").split(",").map((x) => Number(String(x).replace(/^R/i, ""))).filter((x) => Number.isInteger(x) && x > 0);
    if (!ns.length) throw new Error("Usage: handoff run read N[,M]");
    const k = withMemory((m) => markRead(m, ns));
    return out(`${k} run${k === 1 ? "" : "s"} marked read`);
  }
  throw new Error("Usage: handoff run start --cmd CMD | add --pid PID --exit FILE | read N");
}
function handoffCmd() {
  const sub = process.argv[3] || "";
  const text = () => process.argv.slice(4).join(" ").trim();
  try {
    if (sub === "decide") { withMemory((m) => addDecision(m, text())); return out("decision recorded"); }
    if (sub === "problem") { const n = withMemory((m) => addProblem(m, text())); return out(`problem P${n} recorded`); }
    if (sub === "solved") { const n = Number(String(process.argv[4] || "").replace(/^P/i, "")); withMemory((m) => solveProblem(m, n, arg("--note"))); return out(`problem P${n} solved`); }
    if (sub === "next") { withMemory((m) => addNext(m, text())); return out("note for the next session recorded"); }
    if (sub === "run") return handoffRun();
  } catch (e) { fail(e.message); }
  if (sub === "--all") return out(memoryOf(store.read().goal));
  if (sub) fail("Usage: handoff [decide TEXT|problem TEXT|solved N [--note TEXT]|next TEXT|run start|add|read|--all]");
  const r = renderHandoffNow();
  if (!r) fail("No goal, so there is no handoff file.");
  process.stdout.write(`${r.file}\n\n${r.text}`);
}

// --goal's value is verbatim goal text: the argv element right after --goal,
// even when it looks like a flag ("--new", "--dir"). Flag lookups skip that
// one position so goal text is never read back as an option.
const goalText = () => { const i = process.argv.indexOf("--goal"); return i >= 0 ? String(process.argv[i + 1] ?? "") : ""; };
const flagArg = (name, fallback = "") => {
  const gi = process.argv.indexOf("--goal");
  for (let i = 0; i < process.argv.length - 1; i++) if (i !== gi && i !== gi + 1 && process.argv[i] === name) return process.argv[i + 1] ?? fallback;
  return fallback;
};

// ---------------------------------------------------------------- the goal and the driver
// The project folder for a goal: --dir, or a "+ New project" name made in ~/Projects. Throws with a
// human reason when it can't be used (never the home folder itself).
function resolveDir(dirArg, fresh) {
  let dir = path.resolve(dirArg || ".");
  if (fresh) {   // "+ New project" in the folder step: made in ~/Projects with git set up, as Start and CS do
    if (fresh.includes("/") || fresh.startsWith(".")) throw new Error("Use a plain folder name.");
    dir = path.join(process.env.SQUAD_PROJECTS || path.join(process.env.HOME, "Projects"), fresh);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      spawnSync("bash", ["-c", 'source "$1"; init_repo "$2"', "_", path.join(HERE, "folders.sh"), dir], { env: ENV });
    }
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`No such folder: ${dir}`);
  // The live plugin folder is never a project: a job there merges into the
  // shell's watched code (job 1550 — an old goal's dir was the plugin folder
  // and its jobs merged into it). A checkout such as ~/constance-work is.
  if (insidePluginsDir(dir)) throw new Error("That folder is the live plugin; use a checkout such as ~/constance-work.");
  // Never the home folder itself (or anything above it): she and her agents run
  // with permission prompts skipped, so the project folder is their whole world.
  const home = path.resolve(process.env.HOME || "/");
  const real = fs.realpathSync(dir);
  if (real === home || real === "/" || home.startsWith(real.endsWith("/") ? real : real + "/")) throw new Error("Pick a project folder first: Constance never works in your home folder itself.");
  return dir;
}

// This instance's letter for repo claims: A when CONSTANCE_INSTANCE is unset
// or anything else (the same default constance-driverloop uses).
const instId = () => (INSTANCES.includes(process.env.CONSTANCE_INSTANCE) ? process.env.CONSTANCE_INSTANCE : "A");

// True while a sibling instance's state dir exists on disk — the same test
// poolLockNeeded() and the driver loop's claim-release block use. Only then is
// there a shared claims dir; a lone instance never claims and behaves exactly
// as before.
const siblingsExist = () => INSTANCES.map((i) => instStateDir(i, stateDir())).filter((d) => d !== store.dir)
  .some((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });

// Make `text` in `dir` the current goal (refused while one is active). `from` is the queued goal's id.
function beginGoal(text, dir, extra = {}) {
  // The goal that just ended keeps its jobs only in the outcomes log once a
  // fresh goal clears the job list below, so record them first (a still
  // running/paused goal records nothing — its jobs aren't final yet).
  try { const prev = store.read(); recordOutcomes(store.dir, prev.jobs, prev.goal); } catch {}
  const res = store.update((s) => {
    if (s.goal && ["running", "paused"].includes(s.goal.status)) return { busy: s.goal };
    s.goal = { id: randomUUID().slice(0, 8), text, dir, items: parseItems(text), status: "running", session: randomUUID(), startedAt: Date.now(), started: false, ...extra };
    s.jobs = s.jobs.filter((j) => j.status === "running");   // a fresh goal starts a fresh job list
    return s.goal;
  });
  if (res.busy) return res;
  store.log({ kind: "goal", text: `${text} (in ${dir})` });
  return res;
}

function startGoal() {
  const text = goalText().trim();
  if (!text) fail("Tell Constance a goal first.");
  let dir;
  try { dir = resolveDir(flagArg("--dir"), flagArg("--new")); } catch (e) { fail(e.message); }
  // With a sibling instance's state dir on disk the goal's repo is claimed for
  // this instance before it starts, so two Constances never work the same
  // repository at once. A lone instance skips this entirely.
  const shared = sharedDir(stateDir());
  let claim = null;
  if (siblingsExist()) {
    try { claim = claimForGoal({ instance: instId(), dir, shared }); }
    catch (e) { fail(e.message); }
    if (!claim.ok) fail(claim.message);
  }
  const res = beginGoal(text, dir);
  if (res.busy) {
    if (claim) releaseForGoal({ instance: instId(), dir, shared });
    fail(`Constance is already on a goal: "${res.busy.text}". Stop it first, or add this one to her goal queue.`);
  }
  resumeQueue(store.dir);   // the owner starting a goal by hand is the go-ahead for the queue again
  spawnDriver();
  // This command exits at once, so the claim is re-made under the driver's
  // pid (a same-instance re-claim takes it over): a claim recorded under a
  // dead pid would be take-over-able by a sibling while she still runs.
  if (claim) {
    const pid = store.read().goal?.driverPid;
    if (pid) claimForGoal({ instance: instId(), dir, shared, pid });
  }
  out(`Constance is on it: ${text}${noWorkersWarn()}`);
}

// Before a goal starts: when judged() finds no worker, say so in the start
// reply and the log ("No free workers: the Lead Chef will do all the work...").
// Reads the cached data.json only (never runs the collector); "" on any error.
function noWorkersWarn() {
  try {
    const d = readData();
    const nm = (id) => (d.agents || []).find((a) => a && a.id === id)?.name || (id ? id[0].toUpperCase() + id.slice(1) : "Claude");
    const line = noWorkersLine(judged(d), { brainName: nm(brainNow().id) });
    if (!line) return "";
    store.log({ kind: "note", text: line });
    return `\n${line}`;
  } catch { return ""; }
}

// ---------------------------------------------------------------- goal end, history and the goal queue
// Keep the goal that just ended in history.jsonl (once per goal), with its tokens kept first.
function recordHistory(fresh = true) {
  let records = [];
  try { records = keepTokens(fresh); } catch (e) { try { store.log({ kind: "note", text: `token counts failed: ${e.message}` }); } catch {} }
  const s = store.read();
  if (!s.goal || ["running", "paused"].includes(s.goal.status)) return null;
  if (readHistory().some((r) => r.id === s.goal.id)) return null;
  const rec = goalRecord(s.goal, asAccepted(s.jobs), matchJobs(s.jobs, records));
  rec.failReason = s.goal.failReason || "";
  rec.endNotes = s.goal.endNotes || [];
  // The same leverage object status shows, kept on the history line; and, once
  // per goal like the record itself, one lesson naming the handoff that paid
  // off best (jobs carry tokens and their review verdicts for it).
  rec.leverage = leverageView(s, tokenMeter({ jobs: s.jobs, goal: s.goal, records }).goal?.total ?? null);
  const back = bestReturnLesson(s.jobs.filter((j) => j.goal === s.goal.id).map((j) => ({
    ...j, verdict: j.status === "accepted" || j.status === "merged" ? "accept" : j.status === "sent back" ? "send-back" : "review" })));
  if (back) addLesson(back, store.dir);
  fs.appendFileSync(historyFile(), JSON.stringify(rec) + "\n");
  return rec;
}

// `goals`: the owner's goal queue.
function goalsCmd() {
  const sub = process.argv[3], id = process.argv[4];
  try {
    if (sub === "add") {
      const text = goalText().trim();
      // --source phone (the phone server's addGoal) queues the goal needing the
      // owner's approval on the laptop: it is stored with needsApproval and
      // never starts by itself — not here, not in the driver, not on resume.
      const needsApproval = flagArg("--source") === "phone";
      const g = addGoal(store.dir, { text, dir: resolveDir(flagArg("--dir"), flagArg("--new")), needsApproval });
      store.log({ kind: "queue", text: `Goal queued${needsApproval ? " (waiting for approval on the laptop)" : ""}: ${g.text.split("\n")[0].slice(0, 100)} (in ${g.dir})` });
      // Nothing running: the owner adding a goal is the go-ahead, so start it now.
      const cur = store.read().goal, q = readGoalQueue(store.dir);
      if (!needsApproval && (!cur || !["running", "paused"].includes(cur.status))) {
        if (!q.paused && !q.ownerPaused && q.goals.filter((x) => x.needsApproval !== true).length === 1) return startNextNow();
      }
      const wait = needsApproval ? " (waiting for your approval on the laptop)" : q.ownerPaused ? " (the queue is paused: it waits for Resume queue)" : "";
      return out(`Queued: ${g.text.split("\n")[0].slice(0, 100)}${wait}`);
    }
    if (sub === "approve") {
      const g = approveGoal(store.dir, id);
      store.log({ kind: "queue", text: `Goal approved: ${g.text.split("\n")[0].slice(0, 100)}` });
      return out(`Approved: ${g.text.split("\n")[0].slice(0, 100)} — it starts when the goal before it ends well, or now with "goals next".`);
    }
    if (sub === "rm") { const g = removeGoal(store.dir, id); store.log({ kind: "queue", text: `Goal removed from the queue: ${g.text.split("\n")[0].slice(0, 100)}` }); return out("removed"); }
    if (sub === "edit") {
      const text = process.argv.includes("--goal") ? goalText() : undefined;
      const dir = flagArg("--dir") || flagArg("--new") ? resolveDir(flagArg("--dir"), flagArg("--new")) : "";
      editGoal(store.dir, id, { text, dir }); return out("edited");
    }
    if (sub === "move") { moveGoal(store.dir, id, process.argv[5]); return out("moved"); }
    if (sub === "next") return startNextNow();
    if (sub === "pause") {
      const q = holdQueue(store.dir);
      store.log({ kind: "queue", text: "Queue paused by you: the current goal keeps running; no queued goal starts until Resume queue." });
      return out(`Queue paused.${q.goals.length ? ` ${q.goals.length} goal${q.goals.length === 1 ? " waits" : "s wait"}.` : ""}`);
    }
    if (sub === "resume") {
      const q = releaseQueue(store.dir);
      store.log({ kind: "queue", text: "Queue resumed." });
      // Nothing running and nothing stopping it: the next goal starts now, as it would have —
      // unless every queued goal still waits for the owner's approval.
      const cur = store.read().goal;
      if ((!cur || !["running", "paused"].includes(cur.status)) && !q.paused && q.goals.some((g) => g.needsApproval !== true)) return startNextNow();
      return out(`Queue resumed.${q.paused ? ` It is still stopped for you: ${q.paused} Press Start next when ready.` : ""}`);
    }
  } catch (e) { fail(e.message); }
  const q = readGoalQueue(store.dir);
  out({ ...q, goals: q.goals.map((g) => (g.needsApproval === true ? { ...g, waiting: "waiting for your approval on the laptop" } : g)) });
}
// The owner's "Start next": clears a stopped queue and starts the first goal.
function startNextNow() {
  const cur = store.read().goal;
  if (cur && ["running", "paused"].includes(cur.status)) fail("She is already on a goal; the next one starts when it ends.");
  if (readGoalQueue(store.dir).ownerPaused) fail("The queue is paused: press Resume queue to start the next goal.");
  const next = takeNext(store.dir, { force: true });
  if (!next) {
    if (readGoalQueue(store.dir).goals.some((g) => g.needsApproval === true)) fail("The next goal is waiting for your approval on the laptop — approve it with \"goals approve ID\" first.");
    fail("The goal queue is empty.");
  }
  let dir;
  try { dir = resolveDir(next.dir); } catch (e) { const back = addGoal(store.dir, next); moveGoal(store.dir, back.id, "top"); fail(e.message); }
  const res = beginGoal(next.text, dir, { fromQueue: next.id });
  if (res.busy) fail("She is already on a goal.");
  spawnDriver();
  out(`Constance is on it: ${next.text.split("\n")[0]}${noWorkersWarn()}`);
}

// `jobs`: the board snapshot for the panel and `C jobs`.
function jobsCmd() {
  sweep(); releaseHeld();
  const s = store.read();
  out({ goal: s.goal && { text: s.goal.text, dir: s.goal.dir, status: s.goal.status }, queue: s.goal ? queueView(s.goal.dir, store.dir, s.goal.id) : [], copies: copiesView(s), jobs: s.jobs.map(({ prompt, guardBefore, ...j }) => j) });
}

// driver.log in a state dir collects the driver/watcher children's stderr
// (appended, never discarded): when the driver dies without an exit error the
// crash supervisor reads its tail as the crash's evidence. Returns an fd for
// the child's stderr, or null to ignore it.
function driverLogFd(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return fs.openSync(path.join(dir, "driver.log"), "a"); }
  catch { return null; }
}

function spawnDriver() {
  const fd = driverLogFd(store.dir);
  const child = spawn("node", [SELF, "drive"], { detached: true, stdio: ["ignore", "ignore", fd ?? "ignore"], env: ENV });
  child.unref();
  if (fd !== null) try { fs.closeSync(fd); } catch {}
  store.update((s) => { if (s.goal) s.goal.driverPid = child.pid; });
  spawnWatcher();
}

// The same driver+watcher pair for another instance's state dir (recover()
// after a restart): the child gets that instance's CONSTANCE_INSTANCE so it
// opens its own jobs.json, and its pid is recorded there.
function spawnDriverFor(id, dir) {
  const env = { ...ENV, CONSTANCE_INSTANCE: id };
  const fd = driverLogFd(dir);
  const child = spawn("node", [SELF, "drive"], { detached: true, stdio: ["ignore", "ignore", fd ?? "ignore"], env });
  child.unref();
  if (fd !== null) try { fs.closeSync(fd); } catch {}
  const s = dir === store.dir ? store : openStore(dir);
  s.update((st) => { if (st.goal) st.goal.driverPid = child.pid; });
  spawnWatcherFor(dir, env);
}

// True only for our own `node constance.mjs watch` process.
function isWatcher(pid) {
  if (!(pid > 0)) return false;
  try {
    const args = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    return args.some((a) => a.endsWith("constance.mjs")) && args.includes("watch");
  } catch { return false; }
}

function watcherPid() {
  return watcherPidIn(store.dir);
}

function watcherPidIn(dir) {
  try { return Number(fs.readFileSync(path.join(dir, "watcher.pid"), "utf8")); } catch { return 0; }
}

// The notification watcher is a separate read-only process on the session bus.
// It dedupes itself through watcher.pid, so spawning it per driver is safe.
function spawnWatcher() {
  spawnWatcherFor(store.dir, ENV);
}

function spawnWatcherFor(dir, env) {
  if (isWatcher(watcherPidIn(dir))) return;
  const fd = driverLogFd(dir);
  const w = spawn("node", [SELF, "watch"], { detached: true, stdio: ["ignore", "ignore", fd ?? "ignore"], env });
  w.unref();
  if (fd !== null) try { fs.closeSync(fd); } catch {}
}

// The last `lines` lines of a state dir's driver.log ("" when unreadable): the
// crash record's evidence when the driver dies without an exit error.
function driverLogTail(dir, lines = 40) {
  try { return fs.readFileSync(path.join(dir, "driver.log"), "utf8").split("\n").filter((l) => l.trim()).slice(-lines).join("\n"); }
  catch { return ""; }
}

// `watch`: snoop org.freedesktop.Notifications on the session bus (read-only —
// we never call Notify or CloseNotification). Every agent-finished signal is
// matched to a running job, inspected when the done file is missing, or logged
// as the owner's own agent. Single instance via watcher.pid.
async function watch() {
  const pidFile = path.join(store.dir, "watcher.pid");
  try { const p = Number(fs.readFileSync(pidFile, "utf8")); if (isWatcher(p)) process.exit(0); } catch {}
  writeAtomic(pidFile, String(process.pid));
  const bus = spawn("busctl", ["--user", "monitor"], { stdio: ["ignore", "pipe", "ignore"] });
  bus.on("error", () => { store.log({ kind: "note", text: "Notification watcher could not start (busctl missing?)." }); process.exit(0); });
  const parser = new NotifyParser();
  const onEvent = (evt) => {
    // A project-folder job's done file is in its sandbox tmp, not the project:
    // matchJob finds done files through j.worktree, so hand it the tmp as the
    // job's run dir (j.dir still covers folder matching).
    const jobs = store.read().jobs.map((j) => !j.worktree && j.tmp ? { ...j, worktree: j.tmp } : j);
    const ev = handleNotification(evt, { jobs, storeDir: store.dir });
    if (!ev) return;
    if (ev.kind === "agent-done") {
      store.log({ kind: "signal", job: ev.job, agent: ev.agent, text: `"${ev.summary}" — ${ev.inspection}` });
    } else if (ev.kind === "agent-signal") {
      store.log({ kind: "signal", agent: ev.agent, text: `"${ev.summary}" (still running, no done file)` });
    } else {
      store.log({ kind: "signal", agent: ev.agent, text: "finished outside Constance; noted, left alone" });
    }
  };
  let buf = "";
  bus.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const evt = parser.feed(line);
      if (evt) onEvent(evt);
    }
  });
  // A Notify block is emitted when the next bus message starts; on a quiet bus
  // flush anyway so the last notification is never stuck in the parser.
  const flush = setInterval(() => { const evt = parser.end(); if (evt) onEvent(evt); }, 2000);
  bus.on("exit", () => { clearInterval(flush); process.exit(0); });
  // She only listens while she has a goal: once it is done, failed or stopped
  // the watcher (and its busctl) goes away instead of hearing every desktop
  // notification forever. While the goal runs the watcher is also the driver
  // supervisor: a driverPid that stays dead past DRIVER_DEAD_MS is a crash —
  // recorded in driver-crashes.jsonl with driver.log's tail — and she is
  // respawned while the restart budget lasts, else halted for the owner.
  const WATCH_TICK_MS = Number(ENV.CONSTANCE_WATCH_TICK_MS) || 15e3;
  // A dead driverPid must stay dead this long first: `recover` (panel load)
  // gets the first say, so a deliberate restart never lands as a crash.
  const DRIVER_DEAD_MS = Number(ENV.CONSTANCE_DRIVER_DEAD_MS) || 20e3;
  let deadPid = null, deadAt = 0;
  setInterval(() => {
    const g = store.read().goal;
    if (!g || !["running", "paused"].includes(g.status)) { try { bus.kill("SIGTERM"); } catch {} process.exit(0); }
    // Halted by the crash cap: a keep-going.json newer than the halt is the
    // owner's "start her again" — it clears the halt and overrides the cap once.
    if (g.driverHalted) {
      const kg = readKeepGoing(store.dir);
      if (kg && kg.at > (g.driverHaltedAt || 0)) {
        store.update((s) => { if (s.goal) { delete s.goal.driverHalted; delete s.goal.driverHaltedAt; } });
        store.log({ kind: "note", text: "Keep going: picking the goal up again after the driver kept crashing." });
        spawnDriverFor(instId(), store.dir);
      }
      return;
    }
    const pid = Number(g.driverPid) || 0;
    if (alive(pid, "constance.mjs")) { deadPid = null; return; }
    const now = Date.now();
    if (pid !== deadPid) { deadPid = pid; deadAt = now; return; }
    if (now - deadAt < DRIVER_DEAD_MS) return;
    deadPid = null;
    // The drive wrapper records an uncaught crash itself just before exiting:
    // the same pid dying again this soon is that death, not a new one.
    const last = readCrashes(store.dir, DRIVER_DEAD_MS + WATCH_TICK_MS + 30e3).at(-1);
    if (!(last && last.pid === pid)) recordCrash(store.dir, { pid, code: null, error: driverLogTail(store.dir) });
    if (shouldRestart(store.dir)) {
      store.log({ kind: "note", text: "Constance's driver died; a fresh one picks the goal up." });
      spawnDriverFor(instId(), store.dir);
    } else {
      store.update((s) => { if (s.goal) { s.goal.driverHalted = true; s.goal.driverHaltedAt = now; } });
      store.log({ kind: "needs-you", text: crashLine(store.dir) || "Constance's driver keeps crashing; she stays stopped until you start her again." });
    }
  }, WATCH_TICK_MS);
  // Keep the event loop alive for the bus stream.
  await new Promise(() => {});
}

function stopAll() {
  // Jobs that were actually running still get their guard check before their
  // worktrees and temp folders go: a stopped agent's stray changes count too.
  // Held/waiting jobs never launched, so there is nothing to check for them.
  // A job mid-handover to Opus ran too: its worker's partial changes are checked as well.
  const halted = new Set(store.read().jobs.filter((j) => j.status === "running" || j.handingOver).map((j) => j.id));
  const s = store.update((s) => {
    if (s.goal && ["running", "paused"].includes(s.goal.status)) { s.goal.status = "stopped"; s.goal.finishedAt = Date.now(); }
    for (const j of s.jobs) if (j.status === "running" || j.status === "waiting" || j.status === "held") { if (alive(j.pid, cliOf(j))) killGroup(j.pid); j.status = "stopped"; j.stoppedAt = Date.now(); }
    // Stop also cancels pending landing retries: nothing merges after it.
    for (const j of s.jobs) delete j.landRearmAt;
    return JSON.parse(JSON.stringify(s));
  });
  // A self-merge still running in the background dies with everything else;
  // the next sweep clears its flag and the job stays finished for the record.
  for (const j of s.jobs) if (j.selfMerging && alive(j.selfMergePid, "selfmerge")) killGroup(j.selfMergePid);
  // Keep the halted workers' token counts before their worktrees go (only when any ran).
  if (halted.size) keepTokens(true);
  for (const j of s.jobs) if (j.status === "stopped") { if (halted.has(j.id)) guardFinished(j); dropJobTmp(j); if (j.worktree) dropWorktree(j.dir, j.worktree, j.branch, { deleteBranch: true }); }
  const g = s.goal;
  if (g && alive(g.brainPid, brainCli(g.brainId))) killGroup(g.brainPid);
  if (g && alive(g.driverPid, "constance.mjs")) killGroup(g.driverPid);
  if (isWatcher(watcherPid())) killGroup(watcherPid());
  // The goal's repo claim (startGoal) is released now that the driver is
  // gone — tried under the driver's recorded pid and this command's own.
  // Only while a sibling instance's state dir exists, same as the claim.
  if (g?.dir && siblingsExist()) {
    const shared = sharedDir(stateDir());
    releaseForGoal({ instance: instId(), dir: g.dir, shared, pid: g.driverPid });
    releaseForGoal({ instance: instId(), dir: g.dir, shared, pid: process.pid });
  }
  store.log({ kind: "stopped", text: "Stop pressed: Constance and every job halted." });
  try { renderHandoffNow(); } catch (e) { try { store.log({ kind: "note", text: `handoff render failed: ${e.message}` }); } catch {} }   // the project keeps a true handoff for the next goal
  try { recordHistory(false); } catch (e) { try { store.log({ kind: "note", text: `history record failed: ${e.message}` }); } catch {} }   // halted workers' counts were kept above
  out("Stopped.");
}

// Panel load after a restart: every instance with a state dir gets the same
// check — a running/paused goal whose driver is gone gets a fresh driver and
// watcher under its own CONSTANCE_INSTANCE. An instance with no state dir, or
// no active goal, is never touched. The same crash budget the watcher uses
// applies: at the cap (or once halted) she stays stopped until the owner
// starts her again — a fresh goal by hand, or Keep going.
function recover() {
  const base = stateDir(), restarted = [];
  for (const id of INSTANCES) {
    const dir = instStateDir(id, base);
    if (!fs.existsSync(dir)) continue;
    const s = dir === store.dir ? store : openStore(dir);
    const g = s.read().goal;
    if (!g || !["running", "paused"].includes(g.status) || g.driverHalted || alive(g.driverPid, "constance.mjs")) continue;
    if (!shouldRestart(dir)) {
      const now = Date.now();
      s.update((st) => { if (st.goal) { st.goal.driverHalted = true; st.goal.driverHaltedAt = now; } });
      s.log({ kind: "needs-you", text: crashLine(dir) || "Constance's driver keeps crashing; she stays stopped until you start her again." });
      continue;
    }
    s.log({ kind: "note", text: "Picked up again after a restart." });
    spawnDriverFor(id, dir);
    restarted.push(id);
  }
  out(restarted.length ? "restarted" : "ok");
}

// remote-status.txt path the driver heartbeat writes (bound into constance-driverloop).
const remoteFile = () => path.join(store.dir, "remote-status.txt");

// The pieces of the driver loop that stayed here (constance-driverloop.mjs)
// are bound by driveCmd() right before the loop starts, so `status` never
// loads the 1k-line driver module.

// `doctor`: the plain-words setup check for the agents she may hand work to
// (constance-doctor.mjs's rows over constance-doctor-probes.mjs's real probes).
// Read-only and offline: the probes stat PATH, run `<bin> --version` under a
// 5 s cap and read the data.json/settings.json records already on disk —
// nothing is collected fresh, no credential file is opened. The report (and
// the --json rows) always go through redact() before printing.
async function doctorCmd() {
  const [{ doctor, formatReport, redact }, { realProbes }] = await Promise.all([
    import("./constance-doctor.mjs"), import("./constance-doctor-probes.mjs"),
  ]);
  const rows = doctor(realProbes({ data: readData(), settings: readSettings() }));
  if (process.argv.includes("--json")) return out(redact(JSON.stringify(rows, null, 2)));
  // The Claude login monitor's last seven days (bin/claude-login-log.mjs, written by the collector).
  const { readLoginLog, summarize } = await import("./claude-login-log.mjs");
  let login = "";
  try { login = summarize(readLoginLog(STATE)).text; } catch {}
  out(redact(formatReport(rows) + (login ? "\n" + login + "\n" : "")));
}

// `uninstall`: constance-uninstall.mjs's plan/run/main. Its own flags pass
// through (--yes really removes, dry run otherwise); the command's --reset and
// --uninstall spellings become its --scope values.
async function uninstallCmd() {
  const rest = [];
  for (let i = 3; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === "--reset" || a === "--uninstall") rest.push("--scope", a.slice(2));
    else rest.push(a);
  }
  const { main: uninstallMain } = await import("./constance-uninstall.mjs");
  process.exit(uninstallMain(rest));
}

// `joblog`: her per-job launch log (bin/constance-joblog.mjs's job-log.jsonl —
// records are already redacted there, so nothing here can print a token).
// Prints jsonl to stdout by default; --format csv, --since DATE and
// --export FILE (a write inside the plugin folder would reload the shell, so
// it is refused) are the only options.
function joblogCmd() {
  const format = arg("--format") || "jsonl";
  if (format !== "jsonl" && format !== "csv") fail("Usage: joblog [--format jsonl|csv] [--since ISO-DATE] [--export FILE]");
  const since = arg("--since") || null;
  const file = arg("--export");
  const text = exportLog(store.dir, { format, since });
  if (!file) { process.stdout.write(text); return; }
  const target = path.resolve(file);
  const plugins = path.join(process.env.HOME || "", ".config", "omarchy", "plugins");
  if (plugins && (target === plugins || target.startsWith(plugins + path.sep)))
    fail(`Refusing to write inside the plugin folder (${plugins}): a write there reloads the shell.`);
  try { writeAtomic(target, text); } catch (e) { fail(`could not write ${target}: ${e && e.message ? e.message : e}`); }
  out(`wrote ${target}`);
}

// `drive` wrapped for the crash log: an uncaught throw or rejection is recorded
// in driver-crashes.jsonl (the watcher or recover then decides about a restart)
// before the process exits non-zero.
async function driveCmd() {
  const dl = await import("./constance-driverloop.mjs");
  dl.bindDriverDeps({ sweep, releaseHeld, fillSlots, renderHandoffNow, resolveDir, beginGoal, spawnWatcher, recordHistory, tellOwner, remoteFile });
  const crash = (e) => {
    try { recordCrash(store.dir, { pid: process.pid, error: (e && e.stack) || String(e) }); } catch {}
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  try { await dl.drive(); } catch (e) { crash(e); }
}

const cmd = process.argv[2];
if (process.argv[1] === SELF) {
  // A closed pipe (e.g. `status | head -1`) must end quietly, not with an 'write EPIPE' stack trace.
  for (const s of [process.stdout, process.stderr]) s.on("error", (e) => { if (e?.code === "EPIPE") process.exit(0); throw e; });
  // Internal: the detached half of the every-10-landings full-suite check
  // (spawned by maybeFullSuite). The command table lives in
  // constance-commands.mjs, which doesn't know it, so it is intercepted here.
  if (cmd === "fullsuite") await fullSuiteRun();
  else if (cmd === "doctor") await doctorCmd();
  else if (cmd === "uninstall") await uninstallCmd();
  else if (cmd === "joblog") joblogCmd();
  // `status --brief` is the lead's slim read and plain `status` is the panel's
  // poll; both are intercepted here so the command table (and the driver loop)
  // never load for them.
  else if (cmd === "status" && process.argv.slice(3).includes("--brief")) statusBrief();
  else if (cmd === "status") status();
  else {
    const { dispatch } = await import("./constance-commands.mjs");
    await dispatch(cmd, {
      start: startGoal, drive: driveCmd, jobs: jobsCmd, watch, selfmerge: runSelfMerge,
      delegate, wait: waitJob, review, stop: stopAll, takeover: takeoverCmd,
      goals: goalsCmd, handoff: handoffCmd, batchreview: batchReviewCmd, recover,
    });
  }
}
