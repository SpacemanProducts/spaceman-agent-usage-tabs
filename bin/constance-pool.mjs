// Shared helpers for the Constance instances A, B and C. The pool file
// itself (POOL_FILE, in the shared dir the caller picks) is only a lock
// target now: constance-handouts.mjs takes withPoolLock() on
// `${POOL_FILE}.lock` so two instances can't both take the last copy slot,
// and counts slots itself via copySlotsEverywhere/claimCopy. What stays
// here is the decision layer:
//
//   nextInstance([{instance, ready, running}]) -> instance | null
//   planningAllowed(instance, claudeSessionPct) -> boolean
export const POOL_FILE = "devin-pool.json";
// Claude's limits are shared by the instances; near the limit the later
// letters stop planning first while their running Devins keep landing.
// A keeps its existing pace rules (the 90% pause stays).
export const PLANNING_STOP = { A: 90, B: 75, C: 80 };

const RANK = { A: 0, B: 1, C: 2 };
const rank = (i) => (RANK[i] ?? 99);

// Which instance gets the next free slot: only ones with ready work, the
// fewest running first, ties to A then B then C (then name order). null
// when nobody has ready work.
export function nextInstance(copies) {
  const ready = (Array.isArray(copies) ? copies : []).filter((c) => c && Number(c.ready) > 0);
  if (ready.length === 0) return null;
  ready.sort((a, b) =>
    (Number(a.running) || 0) - (Number(b.running) || 0) ||
    rank(a.instance) - rank(b.instance) ||
    String(a.instance).localeCompare(String(b.instance)));
  return ready[0].instance;
}

// May this instance keep planning (delegating edits to its Devins)? Claude's
// session meter is shared, so B stops at 75% and C at 80%; A keeps the
// existing 90% pace line. No reading -> allowed (can't prove the wall).
export function planningAllowed(instance, claudeSessionPct) {
  const pct = Number(claudeSessionPct);
  if (!Number.isFinite(pct)) return true;
  return pct < (PLANNING_STOP[instance] ?? PLANNING_STOP.A);
}
