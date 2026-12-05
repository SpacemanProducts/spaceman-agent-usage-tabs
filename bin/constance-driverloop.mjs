// constance-driverloop.mjs — the driver loop split out of constance.mjs: the
// background `drive` loop itself, its heartbeat, the nextStep decision and
// step-view helpers, and what happens when a goal ends (afterGoal: history,
// the goal queue's advance, the owner notices, the use-it-or-lose-it and
// morning report fallbacks, wall pause/resume inside drive). Shared state
// comes from constance-ctx.mjs — never constance.mjs (that would be an import
// cycle).
//
// The pieces the loop calls that stayed in constance.mjs — the sweep and slot
// filling it runs every tick, the goal start/queue helpers the panel commands
// also use, the handoff re-render, and the owner-facing notices — are bound
// once by bindDriverDeps() before any command runs (same pattern as
// bindStatusDeps() in constance-statusview.mjs).
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { reviewText } from "./constance-agents.mjs";
import { reviewQueue, inHand, overlaps, stateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir, sharedDir, releaseRepo } from "./constance-instances.mjs";
import { claimForGoal, releaseForGoal } from "./constance-goalclaim.mjs";
import { planningAllowed, nextInstance, PLANNING_STOP } from "./constance-pool.mjs";
import { runningSessions } from "./constance-slots.mjs";
import { checklist } from "./constance-checklist.mjs";
import { memoryOf, openStep, endStep, beginStep, handoffFile } from "./constance-handoff.mjs";
import { isNetworkError, backoffMs, rebuildReport } from "./constance-netretry.mjs";
import { nextStep, stepPrompt, resumedFrom, progressMark, MAX_NUDGES } from "./constance-steps.mjs";
import { unreadOrAlive, runsMark, markRead } from "./constance-bgruns.mjs";
import { queueStops, readGoalQueue, pauseQueue, takeNext, addGoal, moveGoal } from "./constance-goalqueue.mjs";
import { pendingTasks, readyTasks } from "./constance-queue.mjs";
import { phase as tidyPhase, isTidyItem, canStartNextGoal } from "./constance-tidyup.mjs";
import { useItOrLoseItOn } from "./constance-spare.mjs";
import { formatItem } from "./constance-backlog.mjs";
import { buildReport, writeReport, lastReportAt } from "./constance-morning.mjs";
import { readMilk, milkPrompt } from "./constance-milk.mjs";
import { readLessons, lessonsBlock, rulesBlock, readProjectRules } from "./constance-lessons.mjs";
import { nextModel, modelName } from "./constance-model.mjs";
import { canResume, keptGoing, readKeepGoing, keepGoingFile, STOP_AT } from "./constance-pace.mjs";
import { resumePlan } from "./constance-resume.mjs";
import { writeWall, wallFile, wallLifted, wallClock, wallForBrain } from "./constance-wall.mjs";
import { brainCommand, brainWall } from "./constance-brain.mjs";
import { brainEnv } from "./constance-takeover.mjs";
import { judgeResult, REVIEW_SCHEMA } from "./agy-headless.mjs";
import { routeModel, logRoute } from "./constance-route.mjs";
import { safeGit } from "./constance-git.mjs";
import { handOut } from "./constance-handouts.mjs";
import { improvePrompt, parseFixes, save as saveImprove, readImprove, followUp } from "./constance-selfimprove.mjs";
import { build as buildProductivity, save as saveProductivity, lastN as lastProductivity } from "./constance-productivity.mjs";
import { tick as progressTick } from "./constance-progress.mjs";
import { TARGET_PER_PCT } from "./constance-leverage.mjs";
import { writeRemoteStatus } from "./constance-remote.mjs";
import { statusPayload, sampleCopiesRunning, lastProgressArgs, SAMPLE_GAP_MS, weekBoard, wallJson, ratioReportFor } from "./constance-statusview.mjs";
import { insidePluginsDir } from "./scratch-root.mjs";
import { saveReport } from "./constance-report.mjs";
import { store, sleep, freshData, readData, ENV, SELF, alive, killGroup, brainNow, brainName, brainCli, brainModel, brainOf, paceNow, readSettings, practiceMode, runDir, writeAtomic, sparePlan, limitOf, asAccepted, readHistory, copySlots, sweepOrphanJobTmps, agentOf } from "./constance-ctx.mjs";

// The pieces of the driver loop that stayed in constance.mjs: sweep,
// releaseHeld, fillSlots and renderHandoffNow (the per-tick work and the
// handoff file), resolveDir, beginGoal, spawnWatcher, recordHistory,
// tellOwner and remoteFile (shared with the panel commands that remain).
// constance.mjs binds them once at startup.
let hooks = {};
export function bindDriverDeps(d) { hooks = d; }

// What a rebuilt final report is built from when the brain's own report file
// is missing or holds a network error (constance-netretry.mjs): the handoff
// text (the rendered file, which carries the checklist states), the store's
// recent log lines, and the commits since the goal started — read through
// safeGit like every other host git call on a project a worker has been in.
function rebuiltReportInput(g, handoffText) {
  let jobLog = [];
  try {
    jobLog = store.readLog(200)
      .map((e) => (e && typeof e === "object" ? [e.kind, e.text ?? e.summary ?? e.message].filter((x) => typeof x === "string" && x.trim()).join(": ") : String(e ?? "")))
      .map((l) => l.trim()).filter(Boolean);
  } catch {}
  const commits = [];
  if (g?.dir) {
    const r = safeGit(g.dir, ["log", "--format=%h %s", "--max-count=200",
      ...(Number(g.startedAt) > 0 ? [`--since=${new Date(Number(g.startedAt)).toISOString()}`] : [])]);
    if (r.status === 0) commits.push(...r.stdout.split("\n").filter(Boolean).reverse());
  }
  return { handoffText, jobLog, commits };
}

// ---------------------------------------------------------------- review packets and the step view
// changedFiles(dir, commit): the paths a commit touched ("" or a non-hex
// commit means none). Used to build a review packet and to spot earlier jobs
// that changed the same files.
function changedFiles(dir, commit) {
  if (!/^[0-9a-f]{7,40}$/i.test(commit || "")) return [];
  const r = safeGit(dir, ["show", "--name-only", "--format=", commit]);
  return r.status === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}

const ARG_MAX_BYTES = 100_000;

// What she needs to review one finished job: its report, changed files, guard
// result, earlier jobs in this goal that touched the same files, and its log's
// tail. `wait` returns it; a review step gets one per job in its prompt.
// One job's report or task inside a review prompt: long ones are cut, with where to read the rest.
export const PACKET_MAX = 6000;
const clipText = (t, where) => typeof t === "string" && t.length > PACKET_MAX
  ? `${t.slice(0, PACKET_MAX)}\n… [cut: ${t.length - PACKET_MAX} more characters${where ? `; read the rest in ${where}` : ""}]` : t;

export function reviewPacket(next, s) {
  const files = changedFiles(next.dir, next.commit);
  // Earlier finished, merged or accepted jobs in this goal that changed the same files: check against them first.
  const earlier = s.jobs.filter((j) => j.id !== next.id && j.goal === next.goal && ["finished", "merged", "accepted"].includes(j.status) && (j.finishedAt || 0) <= (next.finishedAt || 0))
    .map((j) => ({ id: j.id, agent: j.agent, commit: j.commit, shared: overlaps(changedFiles(j.dir, j.commit), files) })).filter((x) => x.shared.length);
  let tail = ""; try { tail = fs.readFileSync(next.log, "utf8").slice(-2500); } catch {}
  return { id: next.id, agent: next.agent, worker: next.worker || null, dir: runDir(next), files: next.files, task: clipText(next.task), summary: clipText(reviewText(next.agent, next.summary), next.log), commit: next.commit, changedFiles: files,
    ...(next.status === "merged" ? { selfMerged: true } : {}),
    guardViolation: next.guardViolation || null,
    checkAgainst: earlier.slice(-10), logTail: reviewText(next.agent, tail) };
}

// The driver's view of a goal's open work, for nextStep(): jobs ready for her
// review (finished or self-merged, not still being checked), and jobs still in
// flight (running, held, waiting, or finished but settling/self-merging).
export function stepView(s) {
  const g = s.goal;
  const mine = s.jobs.filter((j) => !j.goal || j.goal === g?.id);
  const reviewable = [...reviewQueue(mine).filter((j) => !inHand(j)), ...mine.filter((j) => j.status === "merged" && !inHand(j))];
  const inFlight = mine.filter((j) => ["running", "held", "waiting"].includes(j.status) || (["finished", "merged"].includes(j.status) && inHand(j)));
  const items = checklist(g, asAccepted(s.jobs)).items;
  const runs = memoryOf(g).runs;
  return { reviewable, inFlight, items, openItems: items.filter((i) => i.state !== "done"), runs: unreadOrAlive(runs), mark: progressMark({ jobs: mine, items, runs: runsMark(runs) }) };
}

// What is still open on the goal, phrased for the nudge she gets when a clean
// exit leaves work unfinished: checklist items not done and jobs still
// running/held/waiting or finished-but-unreviewed. "" when nothing is open.
export function openWork(s) {
  const g = s.goal;
  if (!g) return "";
  const items = checklist(g, asAccepted(s.jobs)).items.filter((i) => i.state !== "done").map((i) => i.n);
  const jobs = s.jobs.filter((j) => (!j.goal || j.goal === g.id) && ["waiting", "held", "running", "finished", "merged"].includes(j.status));
  const parts = [];
  if (items.length) parts.push(`items ${items.join(", ")} are still open`);
  if (jobs.length) parts.push(`jobs ${jobs.map((j) => j.id).join(", ")} are open`);
  return parts.join(" and ");
}

// ---------------------------------------------------------------- the heartbeat
// The driver's heartbeat (its watch interval and adopt loop): refresh the
// leverage samples and the phone-safe remote status, each at most once a
// minute. statusPayload() does the sampling; nothing is sent anywhere. It also
// ticks the progress ping: the line goes out as a silent notify-send at most
// once per 15 minutes while a goal runs (constance-progress.mjs keeps the
// stamp in her state dir).
let lastBeat = 0;
// notify-send for the progress ping, with test overrides: CONSTANCE_NO_NOTIFY=1
// skips the send, CONSTANCE_NOTIFY_CMD replaces the notify-send binary.
const progressExec = (cmd, args, opts) => {
  if (process.env.CONSTANCE_NO_NOTIFY === "1") return { status: 1 };
  return spawnSync(process.env.CONSTANCE_NOTIFY_CMD || cmd, args, opts);
};
export function heartbeat() {
  const { remoteFile } = hooks;
  const now = Date.now();
  if (now - lastBeat < SAMPLE_GAP_MS) return;
  lastBeat = now;
  try { writeRemoteStatus(statusPayload(), remoteFile()); } catch {}
  try { sampleCopiesRunning(); } catch {}
  try {
    if (lastProgressArgs) progressTick({ ...lastProgressArgs, target: TARGET_PER_PCT, stateFile: path.join(store.dir, "progress.json"), exec: progressExec });
  } catch {}
}

// ---------------------------------------------------------------- the step decision
// How often the driver sweeps while workers work and no brain runs (tests shorten it).
const WAIT_TICK_MS = Number(ENV.CONSTANCE_WAIT_TICK_MS) || 5000;
// The pause between failed brain runs, and the network-retry tuning
// (bin/constance-netretry.mjs): a run whose output is a connectivity error is
// retried with backoff — it never counts toward the three-failure limit and
// its text is never stored as the report — up to NET_RETRY_MAX retries, then
// it takes the ordinary failure path. CONSTANCE_NETRETRY_* shorten it in tests.
const FAIL_RETRY_MS = Number(ENV.CONSTANCE_FAIL_RETRY_MS) || 60e3;
const NET_RETRY_MAX = Number(ENV.CONSTANCE_NETRETRY_MAX) || 8;
const NET_RETRY_BASE_MS = Number(ENV.CONSTANCE_NETRETRY_BASE_MS) || undefined;
const NET_RETRY_CAP_MS = Number(ENV.CONSTANCE_NETRETRY_CAP_MS) || undefined;

// ---------------------------------------------------------------- the shared pool gate
// Instances A/B/C share the one Claude Session meter and the one Devin pool
// (constance-pool.mjs, docs/parallel-constances.md). A plan step is also the
// moment she delegates new edits, so it waits when this instance's letter has
// stopped planning near the shared limit, or when the next free pool slot
// belongs to a sibling with ready work. With no live sibling this is a lone
// instance and the step is returned untouched — exactly the old behavior (A's
// own 90% pace pause already covers its side of the meter).
const instId = () => (INSTANCES.includes(process.env.CONSTANCE_INSTANCE) ? process.env.CONSTANCE_INSTANCE : "A");

// True while a sibling instance's state dir exists — the same test
// poolLockNeeded() uses: only then is there a shared dir for repo claims.
const siblingExists = () => INSTANCES.map((i) => instStateDir(i, stateDir()))
  .filter((d) => d !== store.dir)
  .some((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });

// This instance's Session share as a percent, from the same pace reading the
// drive loop uses; NaN when there is none (planningAllowed allows then).
const sessionPct = () => {
  try {
    const w = paceNow(readData()).windows.find((x) => x && x.title === "Session");
    return w && Number.isFinite(w.used) ? w.used * 100 : NaN;
  } catch { return NaN; }
};

// The Session share (percent) the "a step would hit the pause" hold applies to,
// or NaN when the normal pause line is not in force: the owner pressed Keep
// going, or the reset is close. constance-pace.mjs lets her work on in both.
const holdPct = () => {
  try {
    const ws = paceNow(readData()).windows;
    const w = ws.find((x) => x && x.title === "Session");
    if (!w || !Number.isFinite(w.used) || w.nearReset || ws.some((x) => x && x.used >= STOP_AT)) return NaN;
    return w.used * 100;
  } catch { return NaN; }
};

// One {instance, ready, running} row per instance for pool.nextInstance().
// Sibling rows come from a plain read of their jobs.json and queue — a few
// small files, no locks, cheap enough for a once-per-step check; an
// unreadable or idle sibling counts as no ready work. `shared` turns on only
// when a sibling has a running or paused goal: it shares the meter and may
// resume, so the gate applies; otherwise this instance runs alone.
function poolCopies(s, ready) {
  const id = instId(), copies = [];
  let shared = false;
  for (const inst of INSTANCES) {
    if (inst === id) { copies.push({ instance: inst, ready, running: runningSessions(s.jobs, "devin") }); continue; }
    const sd = instStateDir(inst, stateDir());
    let d = null;
    try { d = JSON.parse(fs.readFileSync(path.join(sd, "jobs.json"), "utf8")); } catch {}
    const jobs = Array.isArray(d?.jobs) ? d.jobs.filter((j) => j && typeof j === "object") : [];
    const g = d?.goal && typeof d.goal === "object" ? d.goal : null;
    const live = !!g && (g.status === "running" || g.status === "paused");
    if (live) shared = true;
    let r = 0;
    if (live && g.status === "running" && g.dir) {
      try {
        const busy = jobs.filter((j) => ["held", "waiting", "running"].includes(j.status)).flatMap((j) => j.files || []);
        r = readyTasks(g.dir, { busyFiles: busy, goal: g.id }, sd).length;
      } catch {}
    }
    copies.push({ instance: inst, ready: r, running: live ? runningSessions(jobs, "devin") : 0 });
  }
  return { copies, shared };
}

// The plan step's pool check; returns the step untouched or a wait instead.
function poolPlanGate(step, s, ready) {
  const { copies, shared } = poolCopies(s, ready);
  if (!shared) return step;
  const id = instId();
  const pct = sessionPct();
  if (!planningAllowed(id, pct)) {
    const stop = PLANNING_STOP[id] ?? PLANNING_STOP.A;
    return { action: "wait", why: `the shared Session limit is at ${Math.round(pct)}% — instance ${id} stops planning at ${stop}%.` };
  }
  const next = nextInstance(copies);
  if (next && next !== id) return { action: "wait", why: `the next free Devin pool slot goes to instance ${next}.` };
  return step;
}

// The step decision for the goal as it stands (constance-steps.mjs).
export function decideStep(s) {
  const v = stepView(s);
  const mem = memoryOf(s.goal);
  const ended = mem.steps.filter((x) => x.endedAt);
  const last = mem.steps.at(-1);
  const g = s.goal;
  // With jobs in flight nextStep() plans instead of waiting while a session
  // slot is free, the ready queue has room and items are open (shouldPlan).
  // freeSlots: Devin's copy limit minus this project's copy jobs still holding
  // a session or slot (copySlots — the same count fillSlots and the panel use).
  // readyTasks: this goal's ready queue, counted the same way the slot
  // sampler counts it. planning: a brain step is already running.
  let slots = 0, ready = 0;
  if (g?.dir) {
    try { slots = Math.max(0, limitOf("devin") - copySlots(s, "devin", g.dir).length); } catch {}
    try {
      const busyFiles = s.jobs.filter((j) => ["held", "waiting", "running"].includes(j.status)).flatMap((j) => j.files || []);
      ready = readyTasks(g.dir, { busyFiles, goal: g.id }, store.dir).length;
    } catch {}
  }
  const planning = !!(g?.brainPid && alive(g.brainPid, brainCli(g.brainId)));
  const pct = holdPct();
  const step = nextStep({ openItems: v.openItems, inFlight: v.inFlight, reviewable: v.reviewable, practice: practiceMode(), needsOwner: !!s.goal.needsOwner,
    pace: Number.isFinite(pct) ? { used: pct / 100 } : null,
    stepsDone: ended.filter((x) => x.outcome === "ok").length, nudges: s.goal.nudges || 0,
    lastMark: last && last.endedAt && last.outcome === "ok" && last.mark !== undefined ? last.mark : null, mark: v.mark,
    lastUnclean: !!last && (!last.endedAt || last.outcome !== "ok"),
    freeSlots: slots, readyTasks: ready, planning, runs: v.runs,
    ...(ENV.CONSTANCE_REVIEW_WAIT_MS ? { waitMs: Number(ENV.CONSTANCE_REVIEW_WAIT_MS) } : {}) });
  return step.action === "plan" ? poolPlanGate(step, s, ready) : step;
}

// One log line per goal with what her brain sessions cost in prompt size: the
// numbers to compare against the old one-long-session goals.
export function logStepTotals() {
  const g = store.read().goal;
  const steps = memoryOf(g).steps;
  if (!steps.length) return;
  const chars = steps.reduce((a, x) => a + (x.promptChars || 0), 0), top = Math.max(...steps.map((x) => x.promptChars || 0));
  const plan = steps.filter((x) => x.kind === "plan").length, rev = steps.filter((x) => x.kind === "review").length;
  store.log({ kind: "steps", sessions: steps.length, plan, review: rev, promptChars: chars, maxPromptChars: top,
    text: `This goal ran ${steps.length} fresh brain session${steps.length === 1 ? "" : "s"} (${plan} planning, ${rev} review); prompts ${chars} chars in all, the largest ${top}.` });
}

// ---------------------------------------------------------------- goal end and the goal queue
// A goal that is itself only tidy-up items (queued by the tidy-up check below)
// never re-queues itself: its first line carries this prefix.
const TIDY_PREFIX = "Tidy-up left over:";
const isTidyGoal = (text) => String(text || "").trimStart().startsWith(TIDY_PREFIX);

// Same project folder? Goal dirs and queued-goal dirs both come through
// resolveDir() (absolute paths); realpath catches symlinked spellings and
// path.resolve covers a folder that can't be realpathed.
const sameDir = (a, b) => {
  if (!a || !b) return false;
  try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return path.resolve(a) === path.resolve(b); }
};

// ---------------------------------------------------------------- self-improvement
// constance-selfimprove.mjs's loop, wired at the goal boundary: when a goal ends
// its improve job's FIX lines are harvested into improve-<goalId>.json (the
// fixes that goal was given, kept for the next goal's first plan step), its
// productivity record is written, and a read-only pass prompt for the NEXT
// goal is built. The pass itself goes to a free Devin through handOut() — the
// same path `C delegate`, the ready queue and auto-retry all use — but only
// once a next goal is running (handOut refuses without one), so the launch
// waits for the beginGoal sites below while the prompt is prepared here while
// the ended goal's jobs are still on the board (beginGoal drops them).
const IMPROVE_PREFIX = "Read-only self-improvement pass";
const isImproveJob = (j) => j && typeof j.task === "string" && j.task.startsWith(IMPROVE_PREFIX);

// Parse the FIX lines out of this goal's finished improve job (its done-file
// summary plus its log tail) and keep them under the goal's own id: they are
// the fixes that goal was supposed to carry out, which the next goal's first
// plan step reports on. A goal can end with the pass still running only when
// it was stopped; that pass's fixes are simply never harvested.
function harvestImprove(s, g) {
  for (const j of s.jobs.filter((x) => x && x.goal === g.id && isImproveJob(x))) {
    if (!j.finishedAt && !["finished", "merged", "accepted", "sent back"].includes(j.status)) continue;
    let text = String(j.summary || "");
    try { if (j.log) text += "\n" + fs.readFileSync(j.log, "utf8").slice(-4000); } catch {}
    const fixes = parseFixes(text);
    try {
      saveImprove(store.dir, g.id, fixes);
      store.log({ kind: "note", text: `Self-improvement: job ${j.id}'s pass kept ${fixes.length} fix${fixes.length === 1 ? "" : "es"} for the next goal's first plan step.` });
    } catch (e) { store.log({ kind: "note", text: `Self-improvement fixes not saved: ${e.message}` }); }
  }
}

// Record the ended goal's productivity numbers (constance-productivity.build —
// whatever isn't known stays null) and return the read-only pass prompt for
// the next goal, with the newest earlier record as the compare so the prompt
// can say what each number "was". "" when the prompt can't be built; the
// harvest above has already run either way.
function selfImproveTask(s, g) {
  try { harvestImprove(s, g); } catch (e) { store.log({ kind: "note", text: `Self-improvement harvest skipped: ${e.message}` }); }
  try {
    const finishedAt = Number(g.finishedAt) || Date.now(), startedAt = Number(g.startedAt) || 0;
    const record = buildProductivity({ goalId: g.id, jobs: s.jobs.filter((j) => j && j.goal === g.id),
      durationMs: finishedAt > startedAt ? finishedAt - startedAt : null, at: finishedAt });
    const earlier = lastProductivity(store.dir, 5);
    try { saveProductivity(store.dir, record); } catch {}
    return improvePrompt(record, earlier[0] || null);
  } catch (e) {
    store.log({ kind: "note", text: `Self-improvement pass not prepared: ${e.message}` });
    return "";
  }
}

// Hand the prepared pass to a free Devin as a read-only job (no --files, same
// as `C delegate --agent devin` with none). Call only while a goal is running.
function handSelfImprove(task) {
  if (!task) return;
  try {
    const r = handOut({ agent: "devin", task, files: [] });
    const what = r.practice ? "practice pass logged" : r.held ? `job ${r.job.id} held (${r.job.heldReason || "no room"})` : `read-only pass handed to ${r.who} as job ${r.job.id}`;
    store.log({ kind: "note", text: `Self-improvement: ${what}.` });
  } catch (e) { store.log({ kind: "note", text: `Self-improvement pass not handed out: ${e.message}` }); }
}

// The first planning step of a goal is told how the previous goal's
// self-improvement fixes went: readImprove() gives the fixes kept under the
// goal that just ended, followUp() marks each done/not-done and whether its
// number moved between the record the fixes answered (the goal before it) and
// the ended goal's own record. Missing data reads "not done / not available"
// — never guessed. "" when there is nothing to say.
function improveFollowUp(g) {
  try {
    const hist = readHistory().filter((r) => r && r.id && String(r.id) !== String(g.id));
    const prev = hist.at(-1), prevPrev = hist.at(-2) || null;
    if (!prev) return "";
    const fixes = readImprove(store.dir, prev.id);
    if (!fixes.length) return "";
    const recs = lastProductivity(store.dir, 10);
    const byGoal = (id) => (id == null ? null : recs.find((r) => String(r.goalId) === String(id)) || null);
    const lines = followUp(fixes, byGoal(prevPrev && prevPrev.id), byGoal(prev.id));
    if (!lines.length) return "";
    return "\n\nHow the last goal's self-improvement fixes went (done, and whether their numbers moved):\n" + lines.map((l) => `- ${l}`).join("\n");
  } catch { return ""; }
}

// A goal just ended (done or failed) in the driver. Record it; then either stop the goal queue and
// tell the owner why, or start the next queued goal. Returns true when a next goal was started.
export function afterGoal() {
  const { recordHistory, tellOwner, resolveDir, beginGoal, spawnWatcher } = hooks;
  const s = store.read(), g = s.goal;
  if (!g || ["running", "paused"].includes(g.status)) return false;
  // Practice runs write no self-improvement record: no fixes file, no
  // productivity record, no pass prompt for the next goal.
  const improveTask = practiceMode() ? "" : selfImproveTask(s, g);
  // Tidy-up (constance-tidyup.mjs): a goal whose only open checklist items are
  // tidy-up work (final tests, version bump, changelog, docs, the report)
  // doesn't end with them undone — they are queued as a follow-up goal in the
  // same folder before the end bookkeeping runs, so takeNext() can start it
  // like any queued goal. Practice runs and stopped goals queue nothing, and a
  // goal that is itself only tidy items never chains another one.
  if (!practiceMode() && g.status !== "stopped" && g.dir && !isTidyGoal(g.text)) {
    const items = checklist(g, asAccepted(s.jobs)).items.filter((i) => i.state !== "done");
    if (items.length && items.every((i) => isTidyItem(i.text))) {
      const jobs = s.jobs.filter((j) => !j.goal || j.goal === g.id);
      const p = tidyPhase({ items: items.map((i) => ({ text: i.text })), jobs, queue: pendingTasks(g.dir, store.dir, g.id) });
      if (p === "tidy") {
        const text = `${TIDY_PREFIX} the open tidy-up items from the goal that just ended.\n` +
          items.map((i, k) => `${k + 1}. ${i.text}`).join("\n");
        try {
          addGoal(store.dir, { text, dir: g.dir });
          store.log({ kind: "note", text: `Tidy-up: ${items.length} open item${items.length === 1 ? "" : "s"} queued as a follow-up goal.` });
        } catch (e) { store.log({ kind: "note", text: `Tidy-up goal not queued: ${e.message}` }); }
      }
    }
  }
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
  // Item 4: a goal's end runs the full-suite watchdog once, forced — the
  // sweep's every-N-landings check alone can leave a goal's merges untested.
  // Same detached spawn as maybeFullSuite() in constance.mjs (this file can't
  // import it: constance.mjs binds these hooks, an import would cycle); the
  // child itself claims fullsuite.lock, so a check already running just
  // no-ops. The force flag goes both ways — '--force' argv and
  // CONSTANCE_FULLSUITE_FORCE=1 — until the fullsuite side lands.
  try {
    const m = (() => { try { const d = JSON.parse(fs.readFileSync(path.join(store.dir, "fullsuite.json"), "utf8")); return d && typeof d === "object" ? d : {}; } catch { return {}; } })();
    if (!alive(m.pid, "fullsuite")) {
      let fd = null;
      try { fd = fs.openSync(path.join(store.dir, "fullsuite.log"), "a"); } catch {}
      try {
        const child = spawn(process.execPath, [SELF, "fullsuite", "--force"], { detached: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"], env: { ...ENV, CONSTANCE_FULLSUITE_FORCE: "1" } });
        child.unref();
        writeAtomic(path.join(store.dir, "fullsuite.json"), `${JSON.stringify({ at: Number(m.at) || 0, pid: child.pid })}\n`);
      } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
    }
  } catch (e) {
    store.log({ kind: "note", text: `goal-end full-suite check could not start: ${e.message}` });
  }
  // A folder job claimed its repo for this instance at launch (claimRepo in
  // constance-handouts); the claim is released when the goal ends. Only while
  // a sibling instance's state dir exists — the same test poolLockNeeded()
  // uses — is there a shared dir to release from; a lone instance is
  // unchanged. A failure is one note, never a throw: the queue must advance.
  try {
    if (g.dir && siblingExists()) {
      // releaseForGoal can't pass the claiming pid (releaseClaim only removes
      // a claim recorded under the same pid), so releaseRepo is called
      // directly with the goal's driver pid.
      try { releaseRepo(instId(), g.dir, sharedDir(stateDir()), { pid: g.driverPid || process.pid }); }
      catch (e) { if (!/not a git repository|could not resolve/.test(e.message)) store.log({ kind: "note", text: `Repo claim not released: ${e.message}` }); }
    }
  } catch (e) { store.log({ kind: "note", text: `Repo claim not released: ${e.message}` }); }
  try { ratioReportFor(g); } catch (e) { store.log({ kind: "note", text: `Ratio report not written: ${e.message}` }); }
  // The ended goal's productivity record (constance-productivity.build): pass
  // what this file has — the rest stays null and lands in missing[]. A failure
  // is a note, never a throw: the goal queue must still advance. Practice runs
  // write no record (selfImproveTask already skipped above).
  if (!practiceMode()) try {
    const finishedAt = Number(g.finishedAt) || Date.now(), startedAt = Number(g.startedAt) || 0;
    saveProductivity(store.dir, buildProductivity({ goalId: g.id,
      jobs: s.jobs.filter((j) => j && j.goal === g.id),
      durationMs: finishedAt > startedAt ? finishedAt - startedAt : null,
      sessionPct: sessionPct(), at: finishedAt }));
  } catch (e) { store.log({ kind: "note", text: `Productivity record not written: ${e.message}` }); }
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
  // Tidy-up gate (constance-tidyup.canStartNextGoal): the next queued goal for
  // the SAME folder may start only while an open job of this goal still holds
  // files — tidy-up's file edits keep it waiting (it stays queued). A goal
  // whose leftovers need no files (a failed goal, a read-only report) never
  // blocks it, whatever phase tidy-up is in. Goals for other folders start
  // exactly as before.
  const peek = q.goals[0];
  if (peek && !q.paused && sameDir(peek.dir, g.dir)) {
    const jobs = s.jobs.filter((j) => !j.goal || j.goal === g.id);
    // "tidy" keeps canStartNextGoal's file check but drops its phase check:
    // holding files is the only thing that may hold the next goal.
    if (!canStartNextGoal({ phase: "tidy", jobs })) {
      store.log({ kind: "note", text: "Tidy-up: the next queued goal for this folder waits — tidy-up still needs file edits." });
      return false;
    }
  }
  const next = takeNext(store.dir);
  if (!next) {
    // The queue is empty. Room an agent would lose at a reset goes to the project's backlog
    // first (use it or lose it); when there's nothing worth doing, the morning report goes out.
    if (startSpareGoal(g, improveTask)) return true;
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
  // Before the next queued goal starts, claim its repo for this instance so
  // two Constances never work the same repository at once — the same
  // sibling-state-dir test as the release above decides whether there is a
  // shared dir to claim in; the driver's own pid is recorded since it is the
  // long-lived process. A live sibling's claim refuses the start: the goal
  // goes back to the top of the queue and the queue stops for the owner,
  // exactly like the folder-can't-be-used path above.
  if (siblingExists()) {
    let claim;
    try { claim = claimForGoal({ instance: instId(), dir, shared: sharedDir(stateDir()), pid: process.pid }); }
    catch (e) { claim = { ok: false, message: `the repo claim check failed: ${e.message}` }; }
    if (!claim.ok) {
      pauseQueue(store.dir, claim.message);
      const back = addGoal(store.dir, next); moveGoal(store.dir, back.id, "top");
      store.log({ kind: "needs-you", text: `Goal queue stopped: ${claim.message}` });
      tellOwner("Constance needs you", claim.message);
      return false;
    }
  }
  const res = beginGoal(next.text, dir, { fromQueue: next.id, driverPid: process.pid });
  if (res.busy) {
    // The claim above was taken but no goal started: give it back so a later
    // goal (or a sibling waiting on the repo) isn't blocked by a dead claim.
    if (siblingExists()) try { releaseRepo(instId(), dir, sharedDir(stateDir()), { pid: process.pid }); } catch {}
    return false;
  }
  store.log({ kind: "note", text: "Started the next goal from the goal queue." });
  handSelfImprove(improveTask);
  spawnWatcher();
  return true;
}

// ---------------------------------------------------------------- use it or lose it, and the morning report
const spareFile = () => path.join(store.dir, "spare.json");
function readSpare() { try { const d = JSON.parse(fs.readFileSync(spareFile(), "utf8")); return { used: Array.isArray(d.used) ? d.used : [] }; } catch { return { used: [] }; } }

// When the goal queue is empty and an agent has room it would lose before a reset, start one goal
// made only of the project's own backlog items (never invented work). Once per reset window, so it
// can't loop; the setting (constanceUseItOrLoseIt) turns it off.
export function startSpareGoal(g, improveTask = "") {
  const { beginGoal, spawnWatcher } = hooks;
  if (!g?.dir || !useItOrLoseItOn(readSettings())) return false;
  // A goal saved with the live plugin folder as its project never gets a
  // spare goal: resolveDir refuses it now, and this is the backstop for old
  // state (job 1550).
  if (typeof g.dir === "string" && insidePluginsDir(g.dir)) {
    store.log({ kind: "note", text: `Use it or lose it: not started — ${g.dir} is the live plugin folder.` });
    return false;
  }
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
  // Claim the repo like the queued-goal path does, so a spare goal never
  // runs beside a sibling's goal in the same repository. Spare goals are
  // optional: a refused claim just skips this one with a log note — no
  // owner notice, no queue pause.
  let claimed = false;
  if (siblingExists()) {
    let claim;
    try { claim = claimForGoal({ instance: instId(), dir: g.dir, shared: sharedDir(stateDir()), pid: process.pid }); claimed = claim.ok; }
    catch (e) { claim = { ok: false, message: `the repo claim check failed: ${e.message}` }; }
    if (!claim.ok) {
      store.log({ kind: "note", text: `Use it or lose it: not started, ${claim.message}` });
      return false;
    }
  }
  const res = beginGoal(text, g.dir, { fromSpare: true, driverPid: process.pid });
  if (res.busy) {
    // The claim was taken but no goal started: give it back.
    if (claimed) releaseForGoal({ instance: instId(), dir: g.dir, shared: sharedDir(stateDir()), pid: process.pid });
    return false;
  }
  writeAtomic(spareFile(), JSON.stringify({ used: [...seen, ...picks.map(key)].slice(-200) }) + "\n");
  store.log({ kind: "note", text: `Use it or lose it: started a backlog goal (${picks.map((p) => `${names[p.agent] || p.agent} ${p.window.title}`).join(", ")}).` });
  handSelfImprove(improveTask);
  spawnWatcher();
  return true;
}

// The morning report: what got done since the last one, tokens, and what needs the owner.
export function morningReport() {
  const { tellOwner } = hooks;
  try {
    const rep = buildReport({ records: readHistory(), since: lastReportAt(store.dir) });
    const file = writeReport(store.dir, rep);
    store.log({ kind: "morning", text: rep.text.trim(), file });
    tellOwner(rep.title, rep.body);
    return rep;
  } catch (e) { store.log({ kind: "note", text: `Morning report not written: ${e.message}` }); return null; }
}

// ---------------------------------------------------------------- the role and the driver
export const ROLE = (dir) => `You are Constance, the quarterback of the owner's coding agents. You run on the owner's one paid plan (Claude). You plan, delegate, review and still play yourself when the work is hard or risky. You have full authority: never stop to ask permission.

Your toolbox is \`node ${SELF} <command>\` (call it C below). Work only in ${dir}.
- \`C pace\`: your own session/weekly pacing. Obey its mode. "normal": keep hard, risky or architectural work, delegate routine well-defined low-risk pieces. "delegate": you are burning your limits too fast, so delegate editing and testing too and keep only planning and review. You never run out of your own limits; the driver pauses you at 90% and resumes after the reset.
- \`C agents\`: who is available right now (under their limits, signed in, readable, free), best scorecard first, each with its record (jobs, accepted, sent back, average tokens and time) and how big a job suits it. Re-check right before every handoff; availability changes as limits reset. No agent is the default: spread work over whoever has spare capacity, and size each task to its agent's record. Never use an agent that isn't listed as available, and never anything that costs money.
- The goal's checklist: \`C status --brief\` shows the goal split into numbered items (checklist), which the owner watches tick. Tag every handoff with the item it is for, \`--item N\` (or \`--item 1,3\`), and give it \`--title "fixing the guard"\`: a few plain words, starting with a verb in -ing form, shown to the owner as "Devin 2 is fixing the guard". An item ticks ONLY when you run \`C check N --note "what proves it"\`; a merged job never ticks it, because one job is often just a part. Once an item's jobs are merged and none is open, check every part of it in the code (new code must be wired in and reachable, not merely written, and a release item needs the version, docs and full tests): then tick it, or delegate what is missing. This applies to items you finished yourself too.
- \`C needs-owner "one plain sentence"\` is only for what truly needs the owner: a decision only they can make, a merge conflict, or a failure that two tries could not fix — never an ordinary failure you can retry or delegate again. Run it before your report; the owner's next queued goal then waits for them instead of starting.
- \`C delegate --agent ID --files a,b --item N --title "..." --task "..."\`: hand off one small, clear task — the smaller and more self-contained, the better; give weaker agents smaller pieces. List every file it may edit; two editing jobs may never share files, and you must not edit a running job's files yourself. For read-only work (investigating a cause, summarizing a file) omit \`--files\`. The tool adds the folder check, git rules, tests/build and done file to the prompt, so the task text itself only needs to say what to do. Add \`--kind hard\` for tricky or risky work and \`--kind routine\` (the default) for the rest; the job card shows why it went where it did.
- Devin may run as several copies at once (up to ${limitOf("devin")}): each editing job gets its own worktree and branch, shows up as Devin 1..${limitOf("devin")}, and merges into the project only after you accept it. Give copies tasks whose files never overlap; if a merge ever conflicts the job is marked and left for the owner — report it, don't force it. Copies ramp up as the machine allows: a delegate may come back "held" — its files are reserved and it starts by itself when the load and free memory allow, so never delegate it again; just keep going.
- Second-try rule: when a job comes back wrong, a redo goes out with \`--again ID\` (the job it redoes). Work sent back twice is never resent as it was: split it into smaller jobs with fewer files each, or do it yourself. \`delegate\` refuses a third try with the same files.
- Use it or lose it: \`C spare\` shows which agents have room they would lose at a reset that is close, and which items of this project's backlog (\`C backlog\`; \`C backlog add --kind review|bug|design|task|test|docs --text "..."\`) could use it. Spend leftover room only on backlog items, never on made-up work just to burn it. Your own leftover Lead Chef time goes to reviews, tangled bugs and design. When you hand a backlog item out, \`C backlog take N --job ID\`; when it is finished, \`C backlog done N\`.
- When a bug's cause is unknown, the first handoff changes nothing: tell the agent to find the cause, report it in a few lines and stop. Send the fix as a second handoff once you know the cause.
- When a large file needs reading, hand that to a free agent to summarize instead of reading it all yourself.
- Some work stays with you, never delegated: live database changes, bugs tangled across many parts of the code, and anything involving secrets or credentials.
- Reviews come to you as review steps: the controller waits for the jobs (never run \`C wait\` yourself) and starts a fresh session with a batch of finished jobs, each with its report, changed files, guard result and log tail. The agent runs the tests and build itself and reports in plain text what changed, the results and the files. Check the report against the goal; read the full diff yourself only when the change is risky or the report doesn't add up. Compare with any earlier job it lists under checkAgainst. Fix small problems yourself or send it back with a new delegate. Then \`C review ID accept|send-back --note "..."\`.
- The handoff file (.constance/handoff.md, given to you in full at the start of every step) is your whole memory between sessions: goal, checklist, job board, decisions, open problems and notes for the next session. Only the controller writes it; never edit it yourself. Record with \`C handoff decide "..."\` (a decision and its reason), \`C handoff problem "..."\` (something unresolved; \`C handoff solved N --note "..."\` once fixed) and \`C handoff next "..."\` (what the next session must know). One line each; the next session knows nothing else. A long background command (a full test sweep, the clean-checkout script) goes through \`C handoff run start --cmd "..."\` (or \`C handoff run add --pid PID --exit FILE\` for one already running): its pid and exit file stay in the handoff's "Background runs" section, each step shows whether it is running or finished with its exit code, and the goal never ends while one is alive or finished unread.
- \`C status --brief\` shows \`practice: true\` during a dry run (the panel's Practice switch, off unless the owner turns it on): plan and delegate exactly as usual — the tool logs each handoff's agent, reason and full prompt instead of launching it — but don't edit files yourself, and say in your report that it was a practice run.
- \`C note "..."\`: a short line in the owner's log for anything he should know.
- \`C queue --task "..." [--files a,b] [--agent ID]\`: while planning, keep a short queue of ready tasks for this project so free agents never sit idle. When a job is reviewed, every free copy slot is filled from the ready queue after each sweep. \`C queue\` lists what is pending, \`C queue rm ID\` drops one.
- \`C signals\`: recent "agent finished" notifications heard from the desktop. One matched to your job means check it; one for an agent with no job is the owner's own run — noted, never touched.
- \`C lesson "..."\`: add one short lesson to your lessons file — something you learned the hard way this goal (a skipped check, a surprise an agent caused, a rule that saved time). It is advice for your future goals, never a rule that overrides the ones above. Read your lessons before each goal; they are already in your first message.
- You work in steps, each a fresh session: a planning step (delegate everything that can start now, queue the rest) or a review batch (review the jobs it lists, delegate follow-ups). Do the step, record what the next session needs with \`C handoff\`, and end your turn; the controller waits for the jobs and starts the next step. Never write the final report while checklist items are still todo or jobs are open.
Before you edit anything, run \`git status\`; commit only your own changes, never push or deploy. When the goal is done and every job is reviewed, finish with a short plain report for the owner: what was done, by whom, the commits, anything left open.`;

// True when the brain's report is the JSON result object `agy --output-format
// json` writes: a whole-document parse, with a first-{-to-last-} retry that
// tolerates stderr noise sharing the report fd. Plain text returns false.
function jsonReport(text) {
  const t = String(text ?? "").trim();
  if (!t.includes("{")) return false;
  const ok = (s) => { try { const v = JSON.parse(s); return !!v && typeof v === "object" && !Array.isArray(v); } catch { return false; } };
  if (ok(t)) return true;
  const a = t.indexOf("{"), z = t.lastIndexOf("}");
  return a >= 0 && z > a && ok(t.slice(a, z + 1));
}

// The antigravity brain's report is judged on every run, JSON envelope or
// plain prose: judgeResult fails a prose-only run ('no JSON result object')
// and a denied status the same way it does on structured output. Other
// brains return null — their exit code alone is the verdict.
export function judgeBrainRun(agentId, code, report) {
  if (agentId !== "antigravity") return null;
  // The report file mixes stdout and stderr on one fd (the spawn's stdio),
  // so it goes to judgeResult merged: stderr denial notices outside the
  // last JSON object are still scanned.
  return judgeResult({ code, stdout: report, merged: true });
}

// The token count one agy brain run reported (judgeResult's {input, output,
// total} shape): the total when the source gave one, else the reported parts
// summed. null when nothing usable was reported — a missing count is never a 0.
export function agyRunTokens(tokens) {
  if (!tokens || typeof tokens !== "object") return null;
  const n = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const total = n(tokens.total);
  if (total !== null) return total;
  const parts = [n(tokens.input), n(tokens.output)].filter((v) => v !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

// The pause reason a standing wall gives right now: the wall's own brain name
// and its reset shown with the date once it is more than a day out
// (constance-wall's wallClock). It keeps the "<Brain> said it hit its limit"
// prefix resumePlan() watches for, so a rewritten reason never unlatches the
// wall pause.
const wallPauseWhy = (w, d) => {
  const name = brainName(d, w && typeof w.brain === "string" && w.brain ? { id: w.brain } : brainNow());
  return `${name} said it hit its limit; paused until ${w.stated ? wallClock(w.until) : `${wallClock(w.until)} (no reset time given), then the readings decide`}.`;
};

// The driver's loop: run her brain one step at a time (constance-steps.mjs
// decides which), sweeping jobs and filling slots while workers work, and
// following a goal that hits her own limit wall to its reset. The helpers it
// shares with the commands that stayed in constance.mjs come from hooks.
export async function drive() {
  const { sweep, releaseHeld, fillSlots, renderHandoffNow } = hooks;
  try { sweepOrphanJobTmps(store); } catch {}
  let failures = 0, netRetries = 0;
  for (;;) {
    const g = store.read().goal;
    if (!g || !["running", "paused"].includes(g.status)) return;
    const dNow = freshData();
    // wall.json belongs to the brain that hit it: another brain's stale wall is
    // ignored and removed before the wall-lifted check or resumePlan see it.
    const hit = wallForBrain(store.dir, wallJson()), lead = hit && brainOf(dNow);
    // An early limit reset ends the wall, and any Keep going pressed for the old window.
    if (hit && wallLifted(hit, lead, lead?.limitsFetchedAt || dNow.generatedAt)) {
      fs.rmSync(wallFile(store.dir), { force: true });
      const kg = readKeepGoing(store.dir);
      if (kg && kg.at <= hit.at) fs.rmSync(keepGoingFile(store.dir), { force: true });
      store.log({ kind: "note", text: "Your limit was reset early, so the wait for the old reset time is over." });
    }
    const p = paceNow(dNow);
    // A goal paused by Claude's own limit wall follows wall.json, not the
    // readings: resumePlan waits out the stated reset plus a grace, then
    // resumes her — no owner ask and no fresh reading required. The raw file
    // is read (not readWall, which expires at `until`) so the grace still
    // counts in the minute after the reset.
    const wallPlan = g.status === "paused" ? resumePlan({ wall: hit, now: Date.now(), goalStatus: g }) : null;
    if (wallPlan?.action === "wait") {
      // Every paused cycle rewrites the reason to the current one, so an old
      // cause never stays; 'paused' is logged only when the text changes.
      const why = wallPauseWhy(hit, dNow);
      if (g.pauseReason !== why) { store.update((s) => { if (s.goal) s.goal.pauseReason = why; }); store.log({ kind: "paused", text: why }); }
      await sleep(60e3); continue;
    }
    if (wallPlan?.action === "resume") {
      store.update((s) => { s.goal.status = "running"; delete s.goal.pauseReason; });
      store.log({ kind: "resumed", text: "The wall's stated reset plus a minute has passed; picking the goal up again." });
      g.status = "running"; delete g.pauseReason;
    } else if (p.mode === "stop") {
      // A standing wall's stop is said with the date-aware wall reason; any
      // other stop keeps pace()'s own words. The stored reason is rewritten
      // every cycle and 'paused' is logged only when the text changes.
      const why = /said it hit its limit/.test(p.reason) && hit ? wallPauseWhy(hit, dNow) : p.reason;
      store.update((s) => { s.goal.status = "paused"; s.goal.pauseReason = why; });
      if (g.pauseReason !== why) store.log({ kind: "paused", text: why });
      await sleep(60e3); continue;
    }
    if (g.status === "paused") {
      // Resume only on a reading that is current: a cached or unreadable one can't prove the
      // limit is gone (Keep going is the owner's own call and doesn't need one).
      const kept = keptGoing(p);
      if (!canResume(p, brainOf(readData()))) {
        const dRead = readData(), bRead = brainNow();
        const signIn = bRead.id === "claude" && agentOf(dRead, "claude")?.loginExpired === true;
        const why = signIn ? "Claude sign-in expired: open Claude Code once"
          : `Waiting for a current reading of ${brainName(dRead, bRead)}'s limits before picking the goal up again.`;
        if (g.pauseReason !== why) { store.update((s) => { s.goal.pauseReason = why; }); store.log({ kind: "paused", text: why }); }
        await sleep(60e3); continue;
      }
      store.update((s) => { s.goal.status = "running"; delete s.goal.pauseReason; });
      store.log({ kind: "resumed", text: kept ? "You chose Keep going; picking the goal up again." : "Back under her limits; picking the goal up again." });
    }
    // After a restart the previous brain run may still be going: adopt it rather than start a second one.
    const cli = brainCli(g.brainId);
    if (alive(g.brainPid, cli)) {
      let killed = false;
      while (alive(g.brainPid, cli)) {
        const st = store.read().goal;
        if (!st || st.status === "stopped") return;
        if (!killed && paceNow(readData()).mode === "stop") { killGroup(g.brainPid); killed = true; }
        try { releaseHeld(); fillSlots(); heartbeat(); } catch {}
        await sleep(5000);
      }
      const st = store.read().goal;
      // The adopted run's step is closed (its exit code is unknown; the board says what it did).
      // A killed one stays open, so the next session is told it was cut off.
      if (st && !killed) store.update((x) => { if (x.goal) { const m = memoryOf(x.goal); if (openStep(m)) { endStep(m, { outcome: "ok" }); openStep(m); } x.goal.handoff = m; } });
      if (!st || st.status !== "running" || killed) continue;
    }
    // What next (constance-steps.mjs): a fresh brain session for a planning step
    // or a review batch, or — while the workers work — no brain at all: the
    // driver sweeps (what \`C wait\` used to do inside her session) and keeps the
    // board and the handoff file current.
    try { sweep(); releaseHeld(); } catch {}
    let st = store.read();
    let step = decideStep(st);
    if (step.action === "wait") {
      for (;;) {
        const cur = store.read().goal;
        if (!cur || cur.status === "stopped") return;
        if (cur.status !== "running" || paceNow(readData()).mode === "stop") break;
        try { sweep(); releaseHeld(); fillSlots(); heartbeat(); renderHandoffNow(); } catch {}
        st = store.read();
        step = decideStep(st);
        if (step.action !== "wait") break;
        await sleep(WAIT_TICK_MS);
      }
      continue;
    }
    if (step.action === "done") {
      if (step.why === "no progress after the nudges") store.log({ kind: "note", text: `The last ${MAX_NUDGES + 1} steps moved nothing (${openWork(st) || "nothing open"}); ending the goal.` });
      let report = (() => { try { return fs.readFileSync(path.join(store.dir, `report-${g.id}.txt`), "utf8").trim(); } catch { return ""; } })();
      // No usable report — empty, or a network error that slipped through —
      // is rebuilt from the handoff, the job log and the commits; the error
      // text is never kept as the report.
      if (!report || isNetworkError(report)) {
        let handoffText = "";
        try { handoffText = renderHandoffNow()?.text || ""; } catch {}
        if (!handoffText && g.dir) { try { handoffText = fs.readFileSync(handoffFile(g.dir, store.dir, ENV).file, "utf8"); } catch {} }
        report = rebuildReport(rebuiltReportInput(g, handoffText));
        saveReport(store.dir, g.id, report);
        store.log({ kind: "note", text: "The brain's own report couldn't be written; the final report was rebuilt from the handoff, the job log and the commits." });
      }
      store.update((s) => { s.goal.status = "done"; s.goal.finishedAt = Date.now(); s.goal.report = report.slice(-4000); });
      logStepTotals();
      store.log({ kind: "report", text: report.slice(-4000) || "(no report)" });
      try { renderHandoffNow(); } catch {}
      if (afterGoal()) { failures = 0; continue; }
      return;
    }
    // The brain is picked fresh at every step: the owner can flip
    // settings.constanceBrain between runs. Wanted-but-not-allowed is told to
    // the owner once per goal, then she quietly stays on Claude Code.
    const b = brainNow();
    if (b.wanted !== "claude" && !b.ok && !g.brainNoteLogged) {
      store.update((s) => { if (s.goal) s.goal.brainNoteLogged = true; });
      store.log({ kind: "note", text: b.why });
    }
    const model = brainModel(dNow, b);
    const kind = step.action;
    // A step that didn't end cleanly (a crash, a restart, a limit pause, a
    // failed run) is closed and the fresh session is told so; everything it did
    // is already on the board, so the handoff file is all it needs.
    const prevStep = memoryOf(st.goal).steps.at(-1);
    const resumed = resumedFrom(prevStep);
    if (prevStep && !prevStep.endedAt) store.update((x) => { if (x.goal) { const m = memoryOf(x.goal); endStep(m, { outcome: "interrupted (a restart or a crash)" }); x.goal.handoff = m; } });
    let nudgeText = "";
    // The nudge cap counts steps in a row: one that follows progress starts over.
    if (!step.nudge && st.goal.nudges) store.update((x) => { if (x.goal) x.goal.nudges = 0; });
    if (step.nudge) {
      const n = (st.goal.nudges || 0) + 1;
      store.update((x) => { if (x.goal) x.goal.nudges = n; });
      nudgeText = `The goal is not finished: ${openWork(st) || "work is still open"}. The last session ended without moving it. Keep going: delegate or review, don't ask.`;
      store.log({ kind: "note", text: `${brainName(dNow, b)} ended a step but the goal is unfinished (${openWork(st)}); a fresh session picks it up, nudge ${n} of ${MAX_NUDGES}.` });
    }
    st = store.read();
    const batch = kind === "review" ? step.jobs.map((id) => st.jobs.find((j) => j.id === id)).filter(Boolean).map((j) => reviewPacket(j, st)) : [];
    const ho = renderHandoffNow() || { text: "", file: "" };
    const unreadRuns = unreadOrAlive(memoryOf(st.goal).runs).unread;
    const firstPlan = kind === "plan" && !memoryOf(st.goal).steps.length;
    // Fresh lessons and this project's own rules ride along on every step (advice only — her core rules never change).
    // The week's drifted intensity is the level she runs on; the owner's Milk
    // Opus slider stays the setting it drifts from (board.week is null without a weekly reading).
    const week = weekBoard(st, dNow);
    const settings = readSettings();
    const milkLevel = week?.effective ?? readMilk(settings);
    const prompt = stepPrompt({ kind, dir: g.dir, handoff: ho.text, handoffPath: ho.file, lessons: lessonsBlock(readLessons(store.dir)), milk: milkPrompt(milkLevel), rules: rulesBlock(readProjectRules(g.dir)), batch, resumed, nudge: nudgeText, ownerGoal: firstPlan ? g.text : "", runs: unreadRuns }) + (firstPlan ? improveFollowUp(st.goal) : "");
    // The finished runs this prompt shows (exit code in the handoff) count as read
    // from here on; the mark below is taken after, so a run that later finishes moves it.
    if (unreadRuns.length) store.update((x) => { if (x.goal) { const m = memoryOf(x.goal); markRead(m, unreadRuns); x.goal.handoff = m; } });
    st = store.read();
    const session = randomUUID();
    const mark = stepView(st).mark;
    store.update((x) => { if (x.goal) { const m = memoryOf(x.goal); beginStep(m, { kind, session, model, jobs: step.jobs || [], promptChars: prompt.length, resumed, mark }); x.goal.handoff = m; } });
    const { cmd, args } = brainCommand({ brain: b.id, model, role: ROLE(g.dir), prompt, session, resume: false, settings, jsonSchema: kind === "review" ? REVIEW_SCHEMA : undefined });
    const reportPath = path.join(store.dir, `report-${g.id}.txt`);
    // Each run writes its raw output to a per-step scratch file; it reaches
    // report-<id>.txt only when it isn't a network error, so a connectivity
    // failure can never become the goal's report (constance-netretry.mjs).
    const stepPath = path.join(store.dir, `report-${g.id}.step-${session}.txt`);
    const fd = fs.openSync(stepPath, "w");
    // Linux refuses a single argument near 128 KiB (spawn E2BIG), which killed the driver. A longer
    // one goes into a file: Claude Code reads it on stdin, other leads are told to open it.
    let input = "ignore";
    const long = args.findIndex((a) => Buffer.byteLength(a) > ARG_MAX_BYTES);
    if (long >= 0) {
      const file = path.join(store.dir, `prompt-${g.id}.txt`);
      writeAtomic(file, args[long]);
      fs.chmodSync(file, 0o600);
      if (cmd === "claude") {
        args[long] = "Your instructions for this step are the text piped in on standard input. Follow them.";
        input = fs.openSync(file, "r");
      } else args[long] = `Your instructions for this step are in the file ${file}. Read all of it, then follow it.`;
    }
    const brain = spawn(cmd, args, { cwd: g.dir, env: brainEnv(cmd, ENV), detached: true, stdio: [input, fd, fd] });
    if (input !== "ignore") fs.closeSync(input);
    store.update((s) => { s.goal.started = true; s.goal.brainPid = brain.pid; s.goal.brainId = b.id; s.goal.brainModel = model; s.goal.session = session; });
    store.log({ kind: "step", step: kind, model, text: `Step ${memoryOf(store.read().goal).steps.at(-1)?.n}: ${kind === "review" ? `review of job${batch.length === 1 ? "" : "s"} ${batch.map((j) => j.id).join(", ")}` : "planning"} in a fresh session (${prompt.length} prompt chars)${resumed ? `, after ${resumed}` : ""}.` });
    // Every step leaves a route line: the step, the model she actually runs on,
    // and why (constance-route.mjs routes planning; a review batch runs on her brain model).
    try {
      store.log({ kind: "route", step: kind, model, text: kind === "plan" ? routeModel("plan", { milk: milkLevel }).why : "a review batch runs on her own brain model" });
      logRoute(path.join(store.dir, "routes.jsonl"), { step: kind, model, job: g.id });
    } catch {}
    let pausedByUs = false;
    const watch = setInterval(() => {
      const cur = store.read().goal;
      if (!cur || cur.status === "stopped") { killGroup(brain.pid); return; }
      try { releaseHeld(); fillSlots(); heartbeat(); } catch {}
      if (paceNow(readData()).mode === "stop") { pausedByUs = true; killGroup(brain.pid); }
    }, 30e3);
    const code = await new Promise((r) => brain.on("exit", (c) => r(c)));
    clearInterval(watch);
    let report = (() => { try { return fs.readFileSync(stepPath, "utf8").trim(); } catch { return ""; } })();
    try { fs.rmSync(stepPath, { force: true }); } catch {}
    // An antigravity brain run with --output-format json leaves one JSON result
    // object in the report file: judgeResult reads its status, text and wall.
    // stdout and stderr share the report fd (the spawn's stdio below), so
    // judgeBrainRun passes it merged:true — denial notices outside the JSON
    // object still feed the denial and wall checks.
    let judged = judgeBrainRun(b.id, code, report);
    if (judged && jsonReport(report)) {
      // The goal's final report is read back from this file: keep the text,
      // not the JSON envelope. A non-JSON report keeps its original text —
      // judged.text is "" there and must never overwrite it.
      report = judged.text;
    }
    const netErr = isNetworkError(report);
    if (!netErr) { try { writeAtomic(reportPath, report); } catch {} }
    // agy --print leaves no transcript folder-usage.py reads, so a headless
    // brain run's tokens would never reach the lead count the Rev Meter shows:
    // keep the run's own reported total on the goal, summed across runs.
    const runTok = judged ? agyRunTokens(judged.tokens) : null;
    if (runTok !== null) store.update((x) => { if (x.goal) x.goal.leadTokens = (Number.isFinite(x.goal.leadTokens) && x.goal.leadTokens >= 0 ? x.goal.leadTokens : 0) + runTok; });
    const close = (outcome) => store.update((x) => { if (x.goal) { const m = memoryOf(x.goal); endStep(m, { outcome, code: code ?? -1, outChars: report.length }); x.goal.handoff = m; } });
    const now = store.read().goal;
    if (!now || now.status === "stopped") { close("stopped by the owner"); try { renderHandoffNow(); } catch {} return; }
    if (pausedByUs) { close("paused for her limits"); continue; }
    // A connectivity failure is not a bad step: retry with backoff and never
    // count it toward the three-failure limit. Its text was never written to
    // report-<id>.txt. Past NET_RETRY_MAX the run takes the ordinary failure
    // path below (netRetries stays at the cap, so a still-dead network fails
    // fast instead of retrying forever); any non-network output resets it.
    if (netErr && netRetries < NET_RETRY_MAX) {
      netRetries++;
      const wait = backoffMs(netRetries, { base: NET_RETRY_BASE_MS, cap: NET_RETRY_CAP_MS });
      close("a network error");
      store.log({ kind: "note", text: `${brainName(freshData(), b)} hit a network error; retrying in ${Math.round(wait / 1000)}s (network retry ${netRetries} of ${NET_RETRY_MAX}).` });
      // The backoff sleep answers a stop quickly instead of sitting out the
      // whole wait (up to the 10-minute cap).
      for (let left = wait; left > 0; left -= 15e3) {
        await sleep(Math.min(15e3, left));
        const cur = store.read().goal;
        if (!cur || cur.status === "stopped") return;
      }
      continue;
    }
    netRetries = netErr ? netRetries : 0;
    if (!netErr && code === 0 && !(judged && !judged.ok)) { close("ok"); failures = 0; try { renderHandoffNow(); } catch {} continue; }
    // Her brain said it hit its limit (Claude's "You've hit your 5-hour limit · resets 5:50pm
    // (America/New_York)", or agy's quota text): a pause until the time it stated, never a
    // failure. pace() reads wall.json and stops her until then.
    const hitLimits = brainOf(freshData()).limits || [];
    // judgeResult's wall flag can fire on JSON fields that never reach the
    // report text; fall back to the same one-hour wait brainWall uses when no
    // limit bar gives a reset time.
    const wall = brainWall(b.id, report, Date.now(), hitLimits)
      || (judged?.wall ? { until: Date.now() + 60 * 60e3, stated: false, text: (judged.text || judged.why || "agy reported a limit").slice(0, 200) } : null);
    if (wall && (code !== 0 || report.length < 400)) {
      writeWall(store.dir, { ...wall, brain: b.id, seen: hitLimits.map((l) => ({ title: l.title, percent: Number(l.percent) })) });
      close("her limit wall");
      // The pause reason must name the wall even when its stated reset already
      // passed (the readings then show "on pace"): resumePlan only follows
      // wall.json for a pause whose reason starts "<Brain> said it hit its limit".
      const wallReason = wallPauseWhy({ ...wall, brain: b.id }, freshData());
      store.update((s) => { if (s.goal) { s.goal.status = "paused"; s.goal.pauseReason = wallReason; } });
      store.log({ kind: "paused", text: wallReason });
      continue;
    }
    // Opus (or whatever she is on) isn't allowed on this Claude plan: drop to the
    // best model that is and run the step again on it. Not a failure.
    const cur = store.read().goal;
    const next = cur && cur.status === "running" && b.id === "claude" ? nextModel(cur.model || "opus", report) : null;
    if (next) {
      close(`a model switch to ${modelName(next)}`);
      store.update((s) => { if (s.goal) s.goal.model = next; });
      store.log({ kind: "model", text: `${modelName(cur.model || "opus")} isn't allowed on this Claude plan; Constance switched to ${modelName(next)} and started the step over.` });
      continue;
    }
    // A judged agy run that isn't ok (a denied approval exits 0) fails here
    // with judgeResult's reason, never silently.
    close(judged ? `a failed run (${judged.why || `exit ${code}`})` : `a failed run (exit ${code})`);
    if (++failures >= 3) {
      const last = report.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) || "";
      const reason = judged
        ? `${brainName(freshData(), b)} failed three times: ${judged.why}${last ? ` Last output: ${last.slice(0, 200)}` : ""}`
        : `${brainName(freshData(), b)} exited with code ${code} three times: ${last ? last.slice(0, 200) : "no output"}`;
      let failedReport = isNetworkError(reason) || isNetworkError(last) || isNetworkError(report)
        ? "Goal failed: repeated connectivity errors prevented the goal from completing."
        : `Goal failed: ${reason}`;
      let failedHandoff = "";
      try { failedHandoff = renderHandoffNow()?.text || ""; } catch {}
      if (!failedHandoff && g.dir) { try { failedHandoff = fs.readFileSync(handoffFile(g.dir, store.dir, ENV).file, "utf8"); } catch {} }
      if (typeof failedHandoff === "string" && failedHandoff.trim()) {
        const safeHandoff = failedHandoff.split("\n").filter((line) => !isNetworkError(line)).join("\n").trim();
        if (safeHandoff) failedReport += `\n\n${safeHandoff}`;
      }
      saveReport(store.dir, g.id, failedReport);
      store.update((s) => { s.goal.status = "failed"; s.goal.finishedAt = Date.now(); s.goal.failReason = reason; });
      logStepTotals();
      store.log({ kind: "failed", text: reason });
      try { renderHandoffNow(); } catch {}
      // A failed goal is a note, not a stop: afterGoal() starts the next queued goal.
      if (afterGoal()) { failures = 0; continue; }
      return;
    }
    store.log({ kind: "note", text: judged
      ? `${brainName(freshData(), b)} run failed: ${judged.why}; retrying in a minute.`
      : `${brainName(freshData(), b)} exited with code ${code}; retrying in a minute.` });
    await sleep(FAIL_RETRY_MS);
  }
}
