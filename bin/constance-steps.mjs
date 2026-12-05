// Constance's brain in steps: what the driver does next, and the prompt a step gets.
//
// Before 1.55.0 a goal was one long Claude Code session (`--session-id`, then
// `--resume` after every restart, pause and nudge) that delegated, sat in
// `C wait`, reviewed and planned again, so every job report and diff she read
// stayed in her context until the goal ended. Now the driver does the waiting
// (no brain runs while workers work) and starts a FRESH session for each
// planning step and each review batch. A step reads only .constance/handoff.md,
// her lessons and what the step needs (a review batch's reports), does the step,
// records what the next session must know (`C handoff ...`) and exits.
//
// nextStep() is pure: the driver hands it the goal's open work and gets one of
//   { action: "done", why }                nothing open (or practice/owner ends it)
//   { action: "review", jobs: [ids] }      a review batch is due
//   { action: "wait", why }                jobs are in flight; no brain session
//   { action: "plan" }                     open items, nothing in flight — or a
//                                          free slot while jobs still run
// A step started when the last clean step moved nothing (same progress mark)
// carries `nudge: true`; past MAX_NUDGES of those the goal ends, as before.

import { shouldPlan } from "./constance-slots.mjs";
import { parseItemArg } from "./constance-checklist.mjs";

export const MAX_NUDGES = 3;
export const REVIEW_BATCH = 5;              // this many waiting reviews start a batch at once
export const REVIEW_WAIT_MS = 25 * 60e3;    // else the oldest waits at most this long while others run
// Risky finished jobs (kind "hard" or a guard violation) get a closer look, so
// they are reviewed first and never more than RISKY_BATCH of them share one
// batch: a bigger backlog of them is reviewed in batches of RISKY_BATCH alone.
export const RISKY_BATCH = 3;
const isRisky = (j) => j.kind === "hard" || j.routeKind === "hard"
  || (Array.isArray(j.guardViolation) ? j.guardViolation.length > 0 : !!j.guardViolation);
const byAge = (a, b) => (Number(a.finishedAt) || 0) - (Number(b.finishedAt) || 0) || (a.id || 0) - (b.id || 0);

// The jobs one review step gets: risky ones first (oldest finish first inside
// each group), capped so one session never gets a pile — the same
// Math.max(batch * 2, 6) ceiling as before, scaled with the bigger batch.
function reviewBatch(jobs, batch) {
  const risky = jobs.filter(isRisky).sort(byAge);
  if (risky.length > RISKY_BATCH) return risky.slice(0, RISKY_BATCH);
  const safe = jobs.filter((j) => !isRisky(j)).sort(byAge);
  return [...risky, ...safe].slice(0, Math.max(batch * 2, 6));
}

// A fingerprint of progress: anything that moves the goal between two steps
// (a new job, a job finishing, a review, a ticked item).
// runs: runsMark() of the tracked background runs (constance-bgruns.mjs), so a
// run finishing (or being read) counts as progress too.
export function progressMark({ jobs = [], items = [], runs = "" }) {
  const finished = jobs.filter((j) => j.finishedAt).length;
  const reviewed = jobs.filter((j) => j.reviewedAt).length;
  const done = items.filter((i) => i.state === "done").length;
  return `${jobs.length}/${finished}/${reviewed}/${done}${runs ? `/${runs}` : ""}`;
}

// A goal never ends while a tracked background run is alive (it waits for it)
// or finished without being read (a plan step reads its exit code first).
// runs = unreadOrAlive() of constance-bgruns.mjs. Practice and an owner flag
// still end the goal: those are not "moved nothing".
function guardRuns(step, runs) {
  if (step.action !== "done" || step.why === "practice run" || step.why === "needs the owner") return step;
  const alive = Array.isArray(runs?.alive) ? runs.alive : [], unread = Array.isArray(runs?.unread) ? runs.unread : [];
  if (alive.length) return { action: "wait", why: `background run${alive.length === 1 ? "" : "s"} R${alive.join(", R")} still going` };
  if (unread.length) return { action: "plan", runs: unread, why: `background run${unread.length === 1 ? "" : "s"} R${unread.join(", R")} finished unread` };
  return step;
}

// openItems: checklist items not done. inFlight: jobs running/held/waiting or a
// finished one still being checked (settling/self-merging). reviewable: finished
// or self-merged jobs ready for her review, each with finishedAt. lastMark is
// the mark when the last cleanly ended step started (null when there is none).
// lastUnclean: the last step was cut off (a crash, restart, limit pause or failed run).
// freeSlots/readyTasks/planning feed shouldPlan(): with jobs in flight a free
// session slot, a queue under READY_MAX and open items mean a plan step, not a wait.
// pace {used, perStep} holds any step that would likely hit the 90% usage pause.
// runs {alive, unread}: tracked background runs (guardRuns above).
export function nextStep(opts = {}) {
  return guardRuns(decide(opts), opts.runs);
}
function decide({ openItems = [], inFlight = [], reviewable = [], practice = false, needsOwner = false, stepsDone = 0,
  nudges = 0, lastMark = null, mark = null, lastUnclean = false, now = Date.now(), batch = REVIEW_BATCH, waitMs = REVIEW_WAIT_MS,
  freeSlots = 0, readyTasks = 0, planning = false, pace = null } = {}) {
  // Practice is one dry-run planning step, and an owner flag ends the goal after the step that raised it.
  if (stepsDone > 0 && (practice || needsOwner)) return { action: "done", why: practice ? "practice run" : "needs the owner" };
  // A step that would probably run into the 90% usage pause waits for the reset
  // instead of starting and being cut off mid-step. pace = { used, perStep }:
  // the session fraction already spent (0..1) and the fraction one step is
  // expected to cost (default 0.03). No pace — or no usable `used` — changes
  // nothing, and a "done"/"wait" answer is never overridden.
  const paceWait = { action: "wait", why: "a step now would likely hit the usage pause" };
  const paced = (step) => {
    if (!pace || step.action === "done" || step.action === "wait") return step;
    const used = Number(pace.used), per = Number(pace.perStep);
    if (!Number.isFinite(used) || used + (Number.isFinite(per) ? per : 0.03) < 0.9) return step;
    return paceWait;
  };
  if (!openItems.length && !inFlight.length && !reviewable.length) return stepsDone > 0 ? { action: "done", why: "nothing open" } : paced({ action: "plan" });
  const stalled = stepsDone > 0 && lastMark !== null && mark !== null && lastMark === mark;
  const nudge = stalled ? { nudge: true } : {};
  // The nudges are spent. That ends the goal only when no job is still out.
  const spent = stalled && nudges >= MAX_NUDGES;
  if (reviewable.length) {
    const oldest = Math.min(...reviewable.map((j) => Number(j.finishedAt) || now));
    if (spent && !inFlight.length) return { action: "done", why: "no progress after the nudges" };
    // A review step is a fresh brain session (~70K tokens of startup), so a
    // partial batch waits for more jobs to land instead of reviewing one or two
    // at a time. It starts at once when nothing else is in flight, when no
    // in-flight job can still finish (only held or queued ones are left), when
    // the batch is full, when the oldest has waited REVIEW_WAIT_MS, or when a
    // risky job waits — those never sit in a queue.
    const moreComing = inFlight.some((j) => j.status !== "held" && j.status !== "waiting");
    if (!spent && (!inFlight.length || !moreComing || reviewable.length >= batch || now - oldest >= waitMs || reviewable.some(isRisky))) {
      const ids = reviewBatch(reviewable, batch).map((j) => j.id);
      return paced({ action: "review", jobs: ids, ...nudge });
    }
  }
  // A cut-off step never finished handing work out: items with no job at all get
  // a planning step now, not after the running jobs come back. (A clean planning
  // step may hold an item back on purpose, so that waits.)
  if (lastUnclean && openItems.some((i) => i.state === "todo" && !(i.jobs || []).length)) return paced({ action: "plan" });
  if (inFlight.length) {
    // Jobs in flight don't idle a free agent slot: shouldPlan() (constance-slots.mjs)
    // plans while a session slot is free, the ready queue is under READY_MAX and
    // items are still open. Only items no open job is tagged to count: an item
    // whose jobs are all running, queued or awaiting review has nothing new to
    // plan, and counting it would plan a step that moves nothing. Coverage
    // comes from the jobs' own --item tags (inFlight/reviewable carry them);
    // an untagged job claims no item, so a single-item goal's copies still
    // leave the item plannable. A due review batch above still wins over plan,
    // and a stalled plan keeps the same nudge cap as any other step.
    const covered = new Set();
    for (const j of [...inFlight, ...reviewable]) for (const n of parseItemArg(j.items)) covered.add(n);
    const unplanned = openItems.filter((i) => !covered.has(i.n));
    // A step that moved nothing while a worker is still going waits for it:
    // planning again changes nothing, and holding an item back until other jobs
    // land is not a stall. With only queued or held jobs left she is nudged.
    const moving = inFlight.some((j) => j.status !== "held" && j.status !== "waiting");
    // While copies are in flight and the ready queue still has tasks, a plan
    // step would only pile more work on top of work already queued to fill the
    // free slots — so it waits. The exception is an open item no job has been
    // tagged to at all: that one needs a plan step now.
    const readyN = Array.isArray(readyTasks) ? readyTasks.length
      : readyTasks && typeof readyTasks === "object" ? Object.keys(readyTasks).length : Number(readyTasks) || 0;
    const jobless = openItems.some((i) => !(i.jobs || []).length);
    const queueFeeds = readyN > 0 && !jobless;
    if (!(stalled && (moving || spent)) && !queueFeeds && shouldPlan({ freeSlots, readyTasks, openItems: unplanned, planning })) {
      return paced({ action: "plan", ...nudge });
    }
    return { action: "wait", why: `${inFlight.length} job${inFlight.length === 1 ? "" : "s"} in flight` };
  }
  // An item held up by a merge conflict is the owner's to untangle: another
  // planning session can't fix it, so when only those are left the goal ends
  // (afterGoal() reports the conflict to the owner).
  if (stepsDone > 0 && openItems.every((i) => i.state === "problem")) return { action: "done", why: "only merge-conflict items are left" };
  if (stalled && nudges >= MAX_NUDGES) return { action: "done", why: "no progress after the nudges" };
  return paced({ action: "plan", ...nudge });
}

// How the last step ended, as the next session is told it ("" = cleanly).
export function resumedFrom(step) {
  if (!step) return "";
  if (!step.endedAt) return `an interrupted session (step ${step.n}, ${step.kind}: a restart or a crash)`;
  if (!step.outcome || step.outcome === "ok") return "";
  return `step ${step.n} (${step.kind}), which ended: ${step.outcome}`;
}

// One job's packet inside a review prompt, kept short: the report capped at
// REPORT_CHARS and the log tail at its last LOG_TAIL_LINES lines, so a batch
// of five stays readable in one session.
const REPORT_CHARS = 1500;
const LOG_TAIL_LINES = 20;
function clipPacket(j) {
  const c = { ...j };
  if (typeof c.summary === "string" && c.summary.length > REPORT_CHARS)
    c.summary = `${c.summary.slice(0, REPORT_CHARS)}\n… [report cut at ${REPORT_CHARS} characters]`;
  if (typeof c.logTail === "string") {
    const lines = c.logTail.split("\n");
    if (lines.length > LOG_TAIL_LINES) c.logTail = ["…", ...lines.slice(-(LOG_TAIL_LINES - 1))].join("\n");
  }
  return c;
}

// The step's first (and only) message. `handoff` is the rendered file's text.
export function stepPrompt({ kind, dir = "", handoff, handoffPath = "", lessons = "", milk = "", rules = "", batch = [], resumed = "", nudge = "", ownerGoal = "", runs = [] }) {
  const P = [];
  if (kind === "review") P.push(`Step: review. Review these ${batch.length} finished job${batch.length === 1 ? "" : "s"}, then end your turn.`);
  else P.push("Step: plan. Plan the next moves for the goal from the handoff below, delegate everything that can start now, then end your turn.");
  if (dir) P.push(`Project folder: ${dir}`);
  P.push("You are a fresh session: the handoff file is everything you know about this goal. Don't run `C wait`: the controller waits for the jobs and starts a fresh session to review them.");
  if (resumed) P.push(`Picking up after ${resumed}. Everything done before is already in the handoff and the board; carry on from there.`);
  if (nudge) P.push(nudge);
  if (Array.isArray(runs) && runs.length) P.push(`Background run${runs.length === 1 ? "" : "s"} R${runs.join(", R")} finished since the last step: read the exit code and log in the handoff's "Background runs" section before deciding that nothing moved.`);
  // The goal's first planning step gets the owner's words verbatim (the handoff
  // shows them as a clipped checklist); later steps work from the handoff.
  if (ownerGoal) P.push("", "Goal from the owner, verbatim:", String(ownerGoal).trimEnd(), "=== end of goal ===");
  P.push("", `=== ${handoffPath || ".constance/handoff.md"} ===`, String(handoff || "").trimEnd(), "=== end of handoff ===");
  if (kind === "review") {
    P.push("", "Jobs to review (oldest finish first). For each: check its report against the goal; read the full diff yourself only when the change is risky or the report doesn't add up; compare with any job listed under checkAgainst. Fix small problems yourself or send it back with a new delegate (`--again ID`). Then `C review ID accept|send-back --note \"...\"`.");
    P.push(`Each job's report is capped at ${REPORT_CHARS} characters and its log tail at the last ${LOG_TAIL_LINES} lines; open the job's own files when you need more.`);
    for (const j of batch) P.push("", JSON.stringify(clipPacket(j)));
  }
  P.push("", "Before you end: record what the next session must know — `C handoff decide \"...\"` for each decision you made, `C handoff problem \"...\"` for anything unresolved (`C handoff solved N` when one is fixed), and `C handoff next \"...\"` for notes to the next session. One line each. For every item marked merged but NOT confirmed that has no open job, check the whole item in the code, then `C check N --note \"...\"` or delegate what is missing. If the goal is finished (every item ticked, no open jobs), end with the short plain report for the owner.");
  return P.join("\n") + lessons + (milk ? "\n" + milk : "") + rules;
}
