// Constance's agent-side session slots: what still holds a live agent session
// and what still holds files, kept separate from copy slots. A copy number
// (constance-jobs' copySlots) stays claimed through review until the job is
// accepted or conflicts, but the AGENT's own session limit counts running
// sessions only: a finished job frees its session the moment it lands, even
// though its files stay claimed until review merges or rejects it.
//
// Planning uses this to start more work while jobs are still in flight — the
// old rule only planned when nothing was in flight at all.
//
// Jobs are plain objects: { id, agent, status, files, items } plus the
// transient flags settling/selfMerging/starting. Statuses come from
// constance-jobs.mjs and constance.mjs: waiting, held, running, finished,
// merged, accepted, "sent back", stopped, conflict, failed.
import { inHand } from "./constance-jobs.mjs";

// A live agent session: "running" jobs, plus "waiting" ones — a held copy that
// releaseHeld() just flipped to waiting is starting, and a fresh delegate sits
// in waiting for a moment before launchJob marks it running. "held" jobs have
// reserved files but no session yet. finished/merged/settling/selfMerging jobs
// are done running even though their files stay claimed. j.starting (or a
// heldStarting flag) marks a held job mid-launch: it counts too.
const SESSION_STATUSES = new Set(["running", "waiting", "starting", "held-starting"]);
export const holdsSession = (j) =>
  !!j && typeof j === "object" && (SESSION_STATUSES.has(j.status) || j.starting === true || j.heldStarting === true);

// Sessions this agent is running right now. agent omitted counts every job in
// the list (callers normally pass one agent's jobs, like copySlots does).
export function runningSessions(jobs, agent) {
  return (jobs || []).filter((j) => holdsSession(j) && (agent === undefined || agent === null || j.agent === agent)).length;
}

// How many more sessions may start: max minus the sessions already held,
// never below 0. `jobs` is normally one agent's jobs and max its published
// limit (Devin: 10, lowered by constanceMaxCopies).
export function freeSlots(jobs, max = 10, agent) {
  const top = Number.isFinite(Number(max)) ? Number(max) : 10;
  return Math.max(0, top - runningSessions(jobs, agent));
}

// Files stay claimed until the job lands (accepted, or self-merged) or is
// rejected (sent back, stopped, failed, conflict): a finished job awaiting
// review — including one settling or self-merging — still owns its files even
// though its session slot is already free. Same open set conflicts() uses,
// plus the in-hand flags. Returns a Set of file paths.
const FILE_STATUSES = new Set(["waiting", "held", "running", "finished"]);
const claimsFiles = (j, now) => FILE_STATUSES.has(j.status) || inHand(j, now);

export function lockedFiles(jobs, now = Date.now()) {
  const out = new Set();
  for (const j of jobs || []) {
    if (!j || typeof j !== "object" || !claimsFiles(j, now)) continue;
    for (const f of j.files || []) if (f) out.add(f);
  }
  return out;
}

// Checklist items that already have open work, for spreading new tasks:
// { "1": 2, "3": 1 } counts the jobs tagged with each item whose files are
// still claimed (the same open set as lockedFiles — queued, running, in
// review). Untagged jobs count toward nothing; a caller that knows the goal
// has one item can treat every job as item 1 itself (jobItems does that).
const itemNumbers = (v) => {
  const list = Array.isArray(v) ? v : String(v ?? "").split(/[,\s]+/);
  return [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
};

export function itemsInProgress(jobs, now = Date.now()) {
  const counts = {};
  for (const j of jobs || []) {
    if (!j || typeof j !== "object" || !claimsFiles(j, now)) continue;
    for (const n of itemNumbers(j.items)) counts[n] = (counts[n] || 0) + 1;
  }
  return counts;
}

export const READY_MAX = 15;
// Plan while there is still room: a free session slot, fewer than READY_MAX
// ready tasks queued, at least one open checklist item, and no planning step
// already running. Jobs may be in flight — planning refills free slots
// instead of waiting for everything to land. Each argument takes a number or
// a list (openItems/readyTasks arrive as checklist/queue arrays) or an
// itemsInProgress-style { item: count } map; planning is a boolean or a list
// of running planning steps.
const count = (v) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : Number(v) || 0);
export function shouldPlan({ freeSlots: slots = 0, readyTasks = 0, openItems = 0, planning = false } = {}) {
  const busy = Array.isArray(planning) ? planning.length > 0 : Boolean(planning);
  return count(slots) > 0 && count(readyTasks) < READY_MAX && count(openItems) > 0 && !busy;
}
