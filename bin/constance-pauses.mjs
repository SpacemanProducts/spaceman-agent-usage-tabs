// Constance's agent pauses: one agent told to hold off for a while (a wall it
// can't pass, a plan that needs the owner, a courtesy stop), kept in her state
// dir so a restart doesn't forget it and the panel can say it in one calm line.
//
// agent-pauses.json in the given state dir:
//   { "<agent>": { reason: "", kind: "", at: <ms epoch>, until: <ms epoch> } }
// kind is the wall's kind from bin/constance-refusal.mjs ("rate-limit", "quota",
// "refusal") or "" — a rate limit gets its own calm per-agent line.
// `until` is an absolute time; a pause with until null gets the default 30
// minute TTL from `now`. Reads drop expired entries (and prune them from the
// file when they were the only thing left to remove); a missing or malformed
// file reads as no pauses, never an error.
import fs from "node:fs";
import path from "node:path";

export const PAUSE_TTL_MS = 30 * 60e3;

const fileOf = (dir) => path.join(dir, "agent-pauses.json");

// Temp file in the same folder + rename, so a concurrent reader never sees a
// torn file; the temp is removed if the rename fails. (Named apart from the
// ctx helper on purpose: constance-atomic.test.mjs scans for that name.)
function saveFile(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

function readPauses(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(fileOf(dir), "utf8"));
    if (!d || typeof d !== "object" || Array.isArray(d)) return {};
    const out = {};
    for (const [agent, p] of Object.entries(d)) {
      if (p && typeof p === "object" && Number.isFinite(Number(p.until))) {
        out[agent] = { reason: String(p.reason || ""), kind: String(p.kind || ""), at: Number(p.at) || 0, until: Number(p.until) };
      }
    }
    return out;
  } catch { return {}; }
}

const savePauses = (dir, pauses) => {
  fs.mkdirSync(dir, { recursive: true });
  saveFile(fileOf(dir), JSON.stringify(pauses, null, 2) + "\n");
};

// Pause one agent. `until` is an absolute ms epoch; null/undefined means
// `now` + PAUSE_TTL_MS. Returns the stored { reason, at, until }.
export function pauseAgent(dir, agent, { reason = "", kind = "", until = null, now = Date.now() } = {}) {
  const untilMs = until == null ? now + PAUSE_TTL_MS : Number(until);
  const pauses = readPauses(dir);
  const p = { reason: String(reason || ""), kind: String(kind || ""), at: now, until: untilMs };
  pauses[agent] = p;
  savePauses(dir, pauses);
  return p;
}

// The pauses still in force at `now`, as { agent: { reason, at, until } }.
// Expired entries are dropped from the result and pruned from the file.
export function activePauses(dir, now = Date.now()) {
  const pauses = readPauses(dir);
  const active = {};
  let expired = 0;
  for (const [agent, p] of Object.entries(pauses)) {
    if (p.until > now) active[agent] = p;
    else expired++;
  }
  if (expired) {
    const kept = {};
    for (const [agent, p] of Object.entries(pauses)) if (p.until > now) kept[agent] = p;
    try { savePauses(dir, kept); } catch {}
  }
  return active;
}

export function isPaused(dir, agent, now = Date.now()) {
  return agent in activePauses(dir, now);
}

// Lift a pause. Returns true when one was actually removed.
export function clearPause(dir, agent) {
  if (!fs.existsSync(fileOf(dir))) return false;
  const pauses = readPauses(dir);
  if (!(agent in pauses)) return false;
  delete pauses[agent];
  savePauses(dir, pauses);
  return true;
}

const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// One calm sentence for the panel, or "" when nothing is paused. With several
// pauses the soonest-expiring one speaks. Agent ids read capitalized ("devin"
// -> "Devin").
// Rate-limited agents are left out here: rateLimitLines() gives each its own line;
// so are fail-streak pauses (failStreakLines in bin/constance-failstreak.mjs).
export function pauseLine(dir, now = Date.now()) {
  const pauses = activePauses(dir, now);
  const names = Object.keys(pauses).filter((a) => pauses[a].kind !== RATE_LIMIT && pauses[a].kind !== FAIL_STREAK);
  if (!names.length) return "";
  const agent = names.reduce((a, b) => (pauses[b].until < pauses[a].until ? b : a));
  const p = pauses[agent];
  const name = agent.charAt(0).toUpperCase() + agent.slice(1);
  const when = `tries again at ${hhmm(p.until)}.`;
  return p.reason ? `${name} paused: said ${p.reason}; ${when}` : `${name} paused; ${when}`;
}

export const RATE_LIMIT = "rate-limit";
// An agent that failed several jobs in a row for the same reason (bin/constance-failstreak.mjs).
export const FAIL_STREAK = "fail-streak";

// One calm line per agent paused on a rate limit (an agent that keeps answering
// 429), e.g. "Kilo Code is rate limited, retrying later." — instead of one
// refusal line per job. `names` maps an agent id to its display name. Sorted by
// name; [] when none. judge() keeps the agent out of handoffs until `until`.
export function rateLimitLines(dir, names = (id) => id, now = Date.now()) {
  const pauses = activePauses(dir, now);
  const nameOf = (a) => { const n = names(a); return n || a.charAt(0).toUpperCase() + a.slice(1); };
  return Object.keys(pauses).filter((a) => pauses[a].kind === RATE_LIMIT).map(nameOf).sort()
    .map((n) => `${n} is rate limited, retrying later.`);
}
