// constance-noworkers.mjs — say plainly when no worker agent is available.
//
// With nobody to delegate to, the Lead Chef (her brain, Claude by default)
// does every piece herself and spends its own tokens. The owner should know
// that before a goal starts and while it runs, in one plain line:
//   "No free workers: the Lead Chef will do all the work and spend Claude tokens."
// `agents` is judged()'s list (bin/constance-ctx.mjs): rows with
// available === true are workers she could hand a job to right now. The brain
// itself counts only when judged() made it available as a worker.

export const workerCount = (agents) => (Array.isArray(agents) ? agents : []).filter((a) => a && a.available === true).length;

// The warning line, or "" when at least one worker is available.
export function noWorkersLine(agents, { brainName = "Claude" } = {}) {
  if (workerCount(agents) > 0) return "";
  const who = String(brainName || "").trim() || "Claude";
  return `No free workers: the Lead Chef will do all the work and spend ${who} tokens.`;
}
