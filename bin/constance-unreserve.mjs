// constance-unreserve.mjs — finds and clears stuck file reservations.
//
// A job reserves its files while it is held, waiting or running
// (constance-jobs.conflicts / constance-slots.lockedFiles), and finished or
// conflict jobs keep them until review on purpose — those are never stuck.
// A reservation IS stuck when the job can never finish or start by itself:
//
//   - running/waiting whose pid is dead (the worker is gone, nothing will
//     ever write its done file),
//   - held while no goal is running (releaseHeld only runs under a running
//     goal, so nothing will ever start it),
//   - held with a PERMANENT heldReason — the agent itself refuses the job
//     until the owner changes something, so waiting never helps.
//
// `unreserve` lists them; `unreserve --yes` stops exactly those (status
// "stopped" + stoppedAt + a note), which frees their files for the next
// handout. Worktrees, branches and tmp folders are never touched here —
// those belong to the job's own cleanup paths.
import { store, alive as ctxAlive } from "./constance-ctx.mjs";

// heldReasons that can't clear by waiting: they mirror judge()'s structural
// refusals (constance-agents.mjs) — the agent isn't installed, can't run
// headless/sandboxed, or would charge. Time-based reasons are NOT here:
// "low memory", "spacing copy starts", "earlier copies are still held",
// "hit its limit", "sign-in needed" and the stale-reading reasons all clear
// by themselves or through the owner's normal sign-in/collector refresh, and
// the held job then starts on its own.
const PERMANENT_HELD = [
  "not installed",
  "interactive only",
  "no headless launch known",
  "bring-your-own-key",
  "would charge",
  "lead chef",
  "can't run sandboxed",
];

export function permanentHeld(reason) {
  const r = String(reason || "").toLowerCase();
  return PERMANENT_HELD.some((p) => r.includes(p));
}

// Why one job's reservation is stuck, or "" when it isn't. `alive` is
// ctx's alive(pid) (injectable for tests); `goalRunning` is whether a goal
// is running right now — releaseHeld's own gate.
export function stuckReason(j, { alive = ctxAlive, goalRunning = false } = {}) {
  if (!j || typeof j !== "object") return "";
  if (j.status === "held") {
    if (!goalRunning) return "held while no goal is running";
    return permanentHeld(j.heldReason) ? `held: ${j.heldReason || "no reason given"} — won't start by itself` : "";
  }
  if (j.status === "running" || j.status === "waiting") return alive(j.pid) ? "" : `pid ${j.pid || "none"} is not running`;
  return "";
}

// The jobs whose file reservations are stuck. finished/conflict (and every
// other status) legitimately hold files until review — never returned.
export function findStuck(jobs, deps = {}) {
  return (Array.isArray(jobs) ? jobs : []).filter((j) => stuckReason(j, deps) !== "");
}

// Stops exactly the jobs findStuck flagged: each id must still be stuck
// inside the locked update — a job that started or finished since the list
// was printed is left alone. Returns what it cleared: { id, agent, was,
// reason, files } per job. Never touches worktrees, branches or tmp folders.
export function clearStuck(stuck, deps = {}) {
  const want = new Set((Array.isArray(stuck) ? stuck : []).map((j) => j && j.id).filter((id) => id != null));
  if (!want.size) return [];
  const now = Date.now();
  return store.update((s) => {
    const cleared = [];
    const goalRunning = deps.goalRunning ?? (s.goal?.status === "running");
    for (const j of s.jobs) {
      if (!want.has(j.id)) continue;
      const reason = stuckReason(j, { ...deps, goalRunning });
      if (!reason) continue;
      const was = j.status;
      j.status = "stopped";
      j.stoppedAt = now;
      j.note = `unreserved: ${reason}`;
      cleared.push({ id: j.id, agent: j.agent, was, reason, files: j.files || [] });
    }
    return cleared;
  });
}
