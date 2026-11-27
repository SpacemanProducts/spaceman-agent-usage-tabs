#!/usr/bin/env node
// Constance, the quarterback. The owner gives her a goal in the panel (the C button); she runs as Claude Code
// on the paid plan (Opus), plans, hands routine pieces to free agents that are under their limits, reviews
// everything that comes back, and reports. This file is both the panel's entry point and the toolbox she
// calls from her own shell:
//
//   start --dir D --goal TEXT   new goal (refused while one is active); starts the driver in the background
//   status                      JSON for the panel: goal, jobs, agents, pace, log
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
//   goals [add --goal T --dir D | rm ID | edit ID [--goal T] [--dir D] | move ID up|down|top|N | next]
//                               the owner's goal queue (the panel's GOAL QUEUE); no subcommand lists it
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
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { kiloPaidVerdict, reviewText } from "./constance-agents.mjs";
import { readMachine, PUBLISHED_MAX } from "./constance-ramp.mjs";
import { reviewQueue, inHand } from "./constance-jobs.mjs";
import { addLesson } from "./constance-lessons.mjs";
import { checkRun, restoreRun } from "./constance-guard.mjs";
import { NotifyParser, handleNotification, recentSignals, recordSignal, jobFinishSignal, logSaysFinished } from "./constance-notify.mjs";
import { peekNext, finishTask, queueView } from "./constance-queue.mjs";
import { dropWorktree } from "./constance-worktree.mjs";
import { tokenMeter, matchJobs } from "./constance-tokens.mjs";
import { parseItems, parseItemArg, checklist } from "./constance-checklist.mjs";
import { goalRecord } from "./constance-board.mjs";
import { readGoalQueue, addGoal, removeGoal, editGoal, moveGoal, takeNext, pauseQueue, resumeQueue, queueStops, holdQueue, releaseQueue } from "./constance-goalqueue.mjs";
import { useItOrLoseItOn } from "./constance-spare.mjs";
import { formatItem } from "./constance-backlog.mjs";
import { buildReport, writeReport, lastReportAt } from "./constance-morning.mjs";
import { bestReturnLesson } from "./constance-leverage.mjs";
import { keepTokens, leverageView, ratioReportFor, bindStatusDeps } from "./constance-statusview.mjs";
import { checkStuck, takeOver, takeoverCmd, bindStuckRunDeps } from "./constance-stuckrun.mjs";
import { finishJob, recordFalseAlarm } from "./constance-stuck.mjs";
import { coversPath, commitForJob, maybeSelfMerge, runSelfMerge, review, batchReviewCmd, bindLandingDeps } from "./constance-landing.mjs";
import { autoRetry, copyRoom, copySlotsEverywhere, delegate, excludeDoneFiles, expireStale, fillSlots, handOut, markRefillTaken, releaseHeld } from "./constance-handouts.mjs";
import { dispatch } from "./constance-commands.mjs";
import { bindDriverDeps, drive, reviewPacket } from "./constance-driverloop.mjs";
import { runFullSuiteDue } from "./constance-autolandrun.mjs";
import { runSuite, testCommands } from "./constance-selfmerge.mjs";
import { SELF, HERE, ENV, store, sleep, arg, out, fail, writeAtomic, alive, killGroup, cliOf, readData, freshData, judged, brainCli, readSettings, limitOf, practiceMode, runDir, jobDoneDir, jobDoneFile, dropJobTmp, tailFile, asAccepted, historyFile, readHistory, sparePlan } from "./constance-ctx.mjs";
import { memoryOf, addDecision, addProblem, solveProblem, addNext, openStep, renderHandoff, handoffFile, writeHandoff } from "./constance-handoff.mjs";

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

function sweep() {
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
      try { done = JSON.parse(fs.readFileSync(f, "utf8")); j.finishedAt = fs.statSync(f).mtimeMs; source = "done-file"; }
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
      if (kiloPaidFail(j)) { dropJobTmp(j); continue; }
      guardFinished(j); commitForJob(j); dropJobTmp(j); autoRetry(j); maybeSelfMerge(j);
    }
    finally { store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) delete x.settling; }); }
  }
  // Whoever's sweep sees the finish logs the return — status polls can beat `wait` to it.
  for (const j of changed) store.log({ kind: "returned", job: j.id, agent: j.agent, worker: j.worker, account: j.account?.label || "", text: j.summary + (j.commit ? ` (commit ${j.commit.slice(0, 9)})` : "") });
  for (const { j, source } of signals) recordSignal(store.dir, jobFinishSignal(j, { source, runDir: jobDoneDir(j) }));
  maybeFullSuite();
  checkStuck();
  fillSlots();
  return changed;
}

// ---------------------------------------------------------------- full-suite watchdog
// Every FULL_SUITE_EVERY landings the project's whole suite runs once, in a
// detached `fullsuite` process — the same shape as spawnSelfMerge: sweep only
// does the cheap checks and spawns, the suite itself is never awaited here
// and never runs under the merge lock. fullsuite.json in her state dir is the
// small marker: `at` is the mergedAt watermark already handed to the
// watchdog, `pid` the running check's. A sweep spawns only when a merged job
// is newer than `at` and no check is alive; the child recounts, advances `at`
// before running (a crash can't recount the same landings) and claims
// fullsuite.lock so two sweeps can't start two suites.
const fullSuiteMarkerFile = () => path.join(store.dir, "fullsuite.json");
const fullSuiteLockFile = () => path.join(store.dir, "fullsuite.lock");
// runSuite's own timeout is 45 min per command; past this a lock is stale.
const FULL_SUITE_STALE_MS = 90 * 60e3;

const readFullSuiteMarker = () => {
  try { const m = JSON.parse(fs.readFileSync(fullSuiteMarkerFile(), "utf8")); return m && typeof m === "object" ? m : {}; } catch { return {}; }
};

// Merged jobs newer than the marker, oldest first (culprit() bisects in that
// order). mergedAt is the landing time constance-landing stamps.
const fullSuiteLandings = (at) => store.read().jobs
  .filter((j) => j.status === "merged" && (j.mergedAt || 0) > at)
  .map((j) => ({ jobId: j.id, mergeCommit: j.mergeCommit || j.commit || "", dir: j.dir || "", mergedAt: j.mergedAt || 0 }))
  .sort((a, b) => a.mergedAt - b.mergedAt);

function maybeFullSuite() {
  try {
    const m = readFullSuiteMarker();
    if (alive(m.pid, "fullsuite")) return;
    if (!fullSuiteLandings(Number(m.at) || 0).length) return;
    let fd = null;
    try { fd = fs.openSync(path.join(store.dir, "fullsuite.log"), "a"); } catch {}
    try {
      const child = spawn(process.execPath, [SELF, "fullsuite"], { detached: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"], env: ENV });
      child.unref();
      // Record the pid at once so the next sweep doesn't spawn a twin while
      // the child is still starting; `at` stays put — the child advances it.
      writeAtomic(fullSuiteMarkerFile(), `${JSON.stringify({ at: Number(m.at) || 0, pid: child.pid })}\n`);
    } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
  } catch (e) {
    store.log({ kind: "note", text: `full-suite check could not start: ${e.message}` });
  }
}

// The detached half: `node constance.mjs fullsuite`. Claims fullsuite.lock
// exclusively (a fresh lock means a check is already running; a stale one is
// taken over), recounts the landings newer than the marker, advances the
// marker, then hands runFullSuiteDue the sandboxed suite — runSuite's
// default launch is suiteLaunch (no network, no bus, fake HOME).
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
    const at = Number(readFullSuiteMarker().at) || 0;
    const landings = fullSuiteLandings(at);
    if (!landings.length) return out("no new landings");
    // Advance the marker before anything else can fail: these landings are
    // handed off now, so a crash or a skip below can't recount them next sweep.
    writeAtomic(fullSuiteMarkerFile(), `${JSON.stringify({ at: landings[landings.length - 1].mergedAt, pid: process.pid })}\n`);
    const repo = [...landings].reverse().find((l) => l.dir)?.dir || store.read().goal?.dir || "";
    if (!repo) {
      store.log({ kind: "note", text: "Full-suite check skipped: the recent landings have no project dir." });
      return out("no project dir");
    }
    const commands = testCommands(repo);
    if (!commands.length) {
      // Landings on a repo with no test command don't count toward the
      // cadence — there is no suite to run.
      store.log({ kind: "note", text: `Full-suite check skipped: ${repo} has no test command.` });
      return out("no test command");
    }
    let r = null;
    try {
      r = await runFullSuiteDue({
        stateDir: store.dir,
        landedSinceLastRun: landings.length,
        runFullSuite: () => runSuite(repo, { commands, env: ENV }),
        landings: landings.map(({ jobId, mergeCommit }) => ({ jobId, mergeCommit })),
      });
    } catch (e) {
      store.log({ kind: "note", text: `Full-suite check failed: ${e.message}` });
    }
    if (r && r.ok === false) store.log({ kind: "note", text: `Full suite red: ${r.log || r.error || "see landsuite.json"}` });
    else if (r) store.log({ kind: "note", text: "Full suite green." });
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
  if (!violations.length) return;
  const did = restoreRun({ dir, badPaths, addedProjects: res.addedProjects || [],
    addedHome: res.addedHome || [], removedHome: res.removedHome || [], removedProjects: res.removedProjects || [] });
  const lesson = `${j.agent} broke a guardrail on job ${j.id}: ${violations.join("; ")}.`;
  addLesson(lesson, store.dir);
  store.update((s) => {
    const x = s.jobs.find((k) => k.id === j.id);
    if (x) { x.guardViolation = violations; x.guardBadPaths = badPaths; }
    const g = (s.guards ||= {})[j.agent] ||= { strikes: 0, violations: [] };
    g.strikes += 1; g.violations.push({ job: j.id, at: Date.now(), what: violations });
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
  try { renderHandoffNow(); } catch {}
  return r.out;
}
function handoffCmd() {
  const sub = process.argv[3] || "";
  const text = () => process.argv.slice(4).join(" ").trim();
  try {
    if (sub === "decide") { withMemory((m) => addDecision(m, text())); return out("decision recorded"); }
    if (sub === "problem") { const n = withMemory((m) => addProblem(m, text())); return out(`problem P${n} recorded`); }
    if (sub === "solved") { const n = Number(String(process.argv[4] || "").replace(/^P/i, "")); withMemory((m) => solveProblem(m, n, arg("--note"))); return out(`problem P${n} solved`); }
    if (sub === "next") { withMemory((m) => addNext(m, text())); return out("note for the next session recorded"); }
  } catch (e) { fail(e.message); }
  if (sub === "--all") return out(memoryOf(store.read().goal));
  if (sub) fail("Usage: handoff [decide TEXT|problem TEXT|solved N [--note TEXT]|next TEXT|--all]");
  const r = renderHandoffNow();
  if (!r) fail("No goal, so there is no handoff file.");
  process.stdout.write(`${r.file}\n\n${r.text}`);
}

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
  // Never the home folder itself (or anything above it): she and her agents run
  // with permission prompts skipped, so the project folder is their whole world.
  const home = path.resolve(process.env.HOME || "/");
  const real = fs.realpathSync(dir);
  if (real === home || real === "/" || home.startsWith(real.endsWith("/") ? real : real + "/")) throw new Error("Pick a project folder first: Constance never works in your home folder itself.");
  return dir;
}

// Make `text` in `dir` the current goal (refused while one is active). `from` is the queued goal's id.
function beginGoal(text, dir, extra = {}) {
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
  const text = arg("--goal").trim();
  if (!text) fail("Tell Constance a goal first.");
  let dir;
  try { dir = resolveDir(arg("--dir"), arg("--new")); } catch (e) { fail(e.message); }
  const res = beginGoal(text, dir);
  if (res.busy) fail(`Constance is already on a goal: "${res.busy.text}". Stop it first, or add this one to her goal queue.`);
  resumeQueue(store.dir);   // the owner starting a goal by hand is the go-ahead for the queue again
  spawnDriver();
  out(`Constance is on it: ${text}`);
}

// ---------------------------------------------------------------- goal end, history and the goal queue
// Keep the goal that just ended in history.jsonl (once per goal), with its tokens kept first.
function recordHistory(fresh = true) {
  let records = [];
  try { records = keepTokens(fresh); } catch {}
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

// Quiet desktop notice (no sound: only the reset cha-ching makes noise).
function tellOwner(title, body) {
  try { spawnSync("notify-send", ["-a", "Constance", "-t", "10000", "-u", "normal", "-i", "dialog-warning", "-h", "boolean:suppress-sound:true", title, body], { env: ENV, timeout: 5000, stdio: "ignore" }); } catch {}
}

// A goal just ended (done or failed) in the driver. Record it; then either stop the goal queue and
// tell the owner why, or start the next queued goal. Returns true when a next goal was started.
function afterGoal() {
  const s = store.read(), g = s.goal;
  if (!g || ["running", "paused"].includes(g.status)) return false;
  // Only `stop` reasons halt the queue; `notes` (a failed goal, unreviewed or
  // merged jobs, open checklist items) are kept on the goal and logged, then
  // the queue goes on. queueStops() sees the jobs as they are — merged jobs
  // included — and counts them as accepted for the checklist itself.
  const { stop, notes } = queueStops(g, s.jobs, { practice: practiceMode() });
  if (stop.length || notes.length) {
    const text = stop.join("; ");
    store.update((x) => {
      if (x.goal && x.goal.id === g.id) {
        if (notes.length) x.goal.endNotes = notes;
        if (stop.length) x.goal.needsOwner = text.charAt(0).toUpperCase() + text.slice(1) + ".";
      }
    });
  }
  if (notes.length) store.log({ kind: "note", text: `Goal ended with: ${notes.join("; ")}. The queue goes on.` });
  recordHistory();
  try { ratioReportFor(g); } catch (e) { store.log({ kind: "note", text: `Ratio report not written: ${e.message}` }); }
  const q = readGoalQueue(store.dir);
  if (stop.length) {
    const text = stop.join("; ");
    if (q.goals.length) {
      pauseQueue(store.dir, text);
      store.log({ kind: "needs-you", text: `Goal queue stopped: ${text}. ${q.goals.length} goal${q.goals.length === 1 ? "" : "s"} wait for you.` });
      tellOwner("Constance needs you", `${text}. The goal queue is stopped until you start the next goal.`);
    } else if (g.fromQueue || g.fromSpare) {
      // The queue ran dry on a goal that needs the owner: the morning report says so (one notice, not two).
      store.log({ kind: "needs-you", text: `${text}.` });
      morningReport();
    } else {
      store.log({ kind: "needs-you", text: `${text}.` });
      tellOwner("Constance needs you", `${text}.`);
    }
    return false;
  }
  // The owner paused the queue: this goal is done and nothing else starts (no queued goal and
  // no use-it-or-lose-it goal) until "Resume queue".
  if (q.ownerPaused) {
    if (q.goals.length) store.log({ kind: "queue", text: `Queue paused: ${q.goals.length} goal${q.goals.length === 1 ? " waits" : "s wait"} until you press Resume queue.` });
    else if (g.fromQueue || g.fromSpare) morningReport();
    return false;
  }
  const next = takeNext(store.dir);
  if (!next) {
    // The queue is empty. Room an agent would lose at a reset goes to the project's backlog
    // first (use it or lose it); when there's nothing worth doing, the morning report goes out.
    if (startSpareGoal(g)) return true;
    if (g.fromQueue || g.fromSpare) morningReport();
    return false;
  }
  let dir;
  try { dir = resolveDir(next.dir); }
  catch (e) {
    pauseQueue(store.dir, `the next goal's folder can't be used: ${e.message}`);
    // Put it back first in line so nothing is lost.
    const back = addGoal(store.dir, next); moveGoal(store.dir, back.id, "top");
    store.log({ kind: "needs-you", text: `Goal queue stopped: the next goal's folder can't be used (${e.message}).` });
    tellOwner("Constance needs you", `The next queued goal's folder can't be used: ${e.message}`);
    return false;
  }
  const res = beginGoal(next.text, dir, { fromQueue: next.id, driverPid: process.pid });
  if (res.busy) return false;
  store.log({ kind: "note", text: "Started the next goal from the goal queue." });
  spawnWatcher();
  return true;
}

// ---------------------------------------------------------------- use it or lose it, and the morning report
const spareFile = () => path.join(store.dir, "spare.json");
function readSpare() { try { const d = JSON.parse(fs.readFileSync(spareFile(), "utf8")); return { used: Array.isArray(d.used) ? d.used : [] }; } catch { return { used: [] }; } }

// When the goal queue is empty and an agent has room it would lose before a reset, start one goal
// made only of the project's own backlog items (never invented work). Once per reset window, so it
// can't loop; the setting (constanceUseItOrLoseIt) turns it off.
function startSpareGoal(g) {
  if (!g?.dir || !useItOrLoseItOn(readSettings())) return false;
  let plan;
  try { plan = sparePlan(g.dir); } catch { return false; }
  const seen = readSpare().used;
  const key = (p) => `${p.agent}:${p.window.title}:${p.window.resetsAt}`;
  const picks = plan.picks.filter((p) => !seen.includes(key(p)));
  if (!picks.length) return false;
  const names = Object.fromEntries((readData().agents || []).map((a) => [a.id, a.name || a.id]));
  const lines = [];
  for (const p of picks) for (const it of p.items)
    lines.push(`${lines.length + 1}. ${p.agent === "claude" ? "You (Constance) do this yourself" : `Hand to ${names[p.agent] || p.agent}`}: ${formatItem(it)} (backlog #${it.id})`);
  const text = [`Use it or lose it: ${plan.reason} Work only on these items from this project's backlog (.constance/backlog.md). If one turns out not to be worth doing, skip it and say why: never make work just to use the room. When an item is finished run \`C backlog done N\` with its backlog number.`, ...lines].join("\n");
  const res = beginGoal(text, g.dir, { fromSpare: true, driverPid: process.pid });
  if (res.busy) return false;
  writeAtomic(spareFile(), JSON.stringify({ used: [...seen, ...picks.map(key)].slice(-200) }) + "\n");
  store.log({ kind: "note", text: `Use it or lose it: started a backlog goal (${picks.map((p) => `${names[p.agent] || p.agent} ${p.window.title}`).join(", ")}).` });
  spawnWatcher();
  return true;
}

// The morning report: what got done since the last one, tokens, and what needs the owner.
function morningReport() {
  try {
    const rep = buildReport({ records: readHistory(), since: lastReportAt(store.dir) });
    const file = writeReport(store.dir, rep);
    store.log({ kind: "morning", text: rep.text.trim(), file });
    tellOwner(rep.title, rep.body);
    return rep;
  } catch (e) { store.log({ kind: "note", text: `Morning report not written: ${e.message}` }); return null; }
}

// `goals`: the owner's goal queue.
function goalsCmd() {
  const sub = process.argv[3], id = process.argv[4];
  try {
    if (sub === "add") {
      const text = arg("--goal").trim();
      const g = addGoal(store.dir, { text, dir: resolveDir(arg("--dir"), arg("--new")) });
      store.log({ kind: "queue", text: `Goal queued: ${g.text.split("\n")[0].slice(0, 100)} (in ${g.dir})` });
      // Nothing running: the owner adding a goal is the go-ahead, so start it now.
      const cur = store.read().goal, q = readGoalQueue(store.dir);
      if (!cur || !["running", "paused"].includes(cur.status)) {
        if (!q.paused && !q.ownerPaused && q.goals.length === 1) return startNextNow();
      }
      return out(`Queued: ${g.text.split("\n")[0].slice(0, 100)}${q.ownerPaused ? " (the queue is paused: it waits for Resume queue)" : ""}`);
    }
    if (sub === "rm") { const g = removeGoal(store.dir, id); store.log({ kind: "queue", text: `Goal removed from the queue: ${g.text.split("\n")[0].slice(0, 100)}` }); return out("removed"); }
    if (sub === "edit") {
      const text = process.argv.includes("--goal") ? arg("--goal") : undefined;
      const dir = arg("--dir") || arg("--new") ? resolveDir(arg("--dir"), arg("--new")) : "";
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
      // Nothing running and nothing stopping it: the next goal starts now, as it would have.
      const cur = store.read().goal;
      if ((!cur || !["running", "paused"].includes(cur.status)) && !q.paused && q.goals.length) return startNextNow();
      return out(`Queue resumed.${q.paused ? ` It is still stopped for you: ${q.paused} Press Start next when ready.` : ""}`);
    }
  } catch (e) { fail(e.message); }
  const q = readGoalQueue(store.dir);
  out(q);
}
// The owner's "Start next": clears a stopped queue and starts the first goal.
function startNextNow() {
  const cur = store.read().goal;
  if (cur && ["running", "paused"].includes(cur.status)) fail("She is already on a goal; the next one starts when it ends.");
  if (readGoalQueue(store.dir).ownerPaused) fail("The queue is paused: press Resume queue to start the next goal.");
  const next = takeNext(store.dir, { force: true });
  if (!next) fail("The goal queue is empty.");
  let dir;
  try { dir = resolveDir(next.dir); } catch (e) { const back = addGoal(store.dir, next); moveGoal(store.dir, back.id, "top"); fail(e.message); }
  const res = beginGoal(next.text, dir, { fromQueue: next.id });
  if (res.busy) fail("She is already on a goal.");
  spawnDriver();
  out(`Constance is on it: ${next.text.split("\n")[0]}`);
}

// `jobs`: the board snapshot for the panel and `C jobs`.
function jobsCmd() {
  sweep(); releaseHeld();
  const s = store.read();
  out({ goal: s.goal && { text: s.goal.text, dir: s.goal.dir, status: s.goal.status }, queue: s.goal ? queueView(s.goal.dir, store.dir, s.goal.id) : [], copies: copiesView(s), jobs: s.jobs.map(({ prompt, guardBefore, ...j }) => j) });
}

function spawnDriver() {
  const child = spawn("node", [SELF, "drive"], { detached: true, stdio: "ignore", env: ENV });
  child.unref();
  store.update((s) => { if (s.goal) s.goal.driverPid = child.pid; });
  spawnWatcher();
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
  try { return Number(fs.readFileSync(path.join(store.dir, "watcher.pid"), "utf8")); } catch { return 0; }
}

// The notification watcher is a separate read-only process on the session bus.
// It dedupes itself through watcher.pid, so spawning it per driver is safe.
function spawnWatcher() {
  if (isWatcher(watcherPid())) return;
  const w = spawn("node", [SELF, "watch"], { detached: true, stdio: "ignore", env: ENV });
  w.unref();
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
  // notification forever.
  setInterval(() => {
    const g = store.read().goal;
    if (!g || !["running", "paused"].includes(g.status)) { try { bus.kill("SIGTERM"); } catch {} process.exit(0); }
  }, 15e3);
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
  store.log({ kind: "stopped", text: "Stop pressed: Constance and every job halted." });
  try { renderHandoffNow(); } catch {}   // the project keeps a true handoff for the next goal
  try { recordHistory(false); } catch {}   // halted workers' counts were kept above
  out("Stopped.");
}

function recover() {
  const g = store.read().goal;
  if (g && ["running", "paused"].includes(g.status) && !alive(g.driverPid, "constance.mjs")) {
    store.log({ kind: "note", text: "Picked up again after a restart." });
    spawnDriver();
    return out("restarted");
  }
  out("ok");
}

// remote-status.txt path the driver heartbeat writes (bound into constance-driverloop).
const remoteFile = () => path.join(store.dir, "remote-status.txt");

// The pieces of the driver loop that stayed here (constance-driverloop.mjs):
// the per-tick sweep and slot filling, the goal start/queue helpers the panel
// commands also use, the handoff re-render, and the owner-facing notices.
bindDriverDeps({ sweep, releaseHeld, fillSlots, renderHandoffNow, resolveDir, beginGoal, spawnWatcher, recordHistory, tellOwner, remoteFile });

const cmd = process.argv[2];
if (process.argv[1] === SELF) {
  // A closed pipe (e.g. `status | head -1`) must end quietly, not with an 'write EPIPE' stack trace.
  for (const s of [process.stdout, process.stderr]) s.on("error", (e) => { if (e?.code === "EPIPE") process.exit(0); throw e; });
  // Internal: the detached half of the every-10-landings full-suite check
  // (spawned by maybeFullSuite). The command table lives in
  // constance-commands.mjs, which doesn't know it, so it is intercepted here.
  if (cmd === "fullsuite") await fullSuiteRun();
  else await dispatch(cmd, {
    start: startGoal, drive, jobs: jobsCmd, watch, selfmerge: runSelfMerge,
    delegate, wait: waitJob, review, stop: stopAll, takeover: takeoverCmd,
    goals: goalsCmd, handoff: handoffCmd, batchreview: batchReviewCmd, recover,
  });
}
