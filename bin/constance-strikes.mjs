// Guardrail strikes expire: after EXPIRE_AFTER clean jobs in a row (no guard
// violation) an agent's strikes drop to 0, so its task-size cap lifts again.
// A violation resets the streak. Strikes recorded before the streak existed
// (no `cleanStreak` on the guard entry) are seeded from the scorecard's recent
// reviewed jobs that finished after the agent's last violation: every such job
// passed the guard, since a violation is recorded with its job.

export const EXPIRE_AFTER = 20;

function lastViolationAt(guard) {
  const v = Array.isArray(guard?.violations) ? guard.violations : [];
  let at = 0;
  for (const x of v) if (Number(x?.at) > at) at = Number(x.at);
  return at;
}

// Clean jobs in a row as far as the record shows. `recent` is the agent's
// scorecard `recent` list ([{ job, at }]); used only when no streak is stored.
export function cleanStreak(guard, recent = []) {
  if (!guard || typeof guard !== "object") return 0;
  if (Number.isInteger(guard.cleanStreak) && guard.cleanStreak >= 0) return guard.cleanStreak;
  const since = lastViolationAt(guard);
  return (Array.isArray(recent) ? recent : []).filter((r) => Number(r?.at) > since).length;
}

// Strikes that still count. Never negative, never NaN.
export function effectiveStrikes(guard, recent = []) {
  const n = Number(guard?.strikes);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return cleanStreak(guard, recent) >= EXPIRE_AFTER ? 0 : Math.floor(n);
}

// Mutates the guard entry after a clean guard pass. Returns true when this
// pass expired the strikes.
export function noteClean(guard, recent = []) {
  if (!guard || typeof guard !== "object") return false;
  guard.cleanStreak = cleanStreak(guard, recent) + 1;
  if (Number(guard.strikes) > 0 && guard.cleanStreak >= EXPIRE_AFTER) {
    guard.strikes = 0;
    guard.expiredAt = Date.now();
    return true;
  }
  return false;
}

// Mutates the guard entry on a violation: the streak starts over.
export function noteViolation(guard) {
  if (guard && typeof guard === "object") guard.cleanStreak = 0;
}
