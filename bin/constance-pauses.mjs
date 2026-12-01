// Constance's agent pauses: one agent told to hold off for a while (a wall it
// can't pass, a plan that needs the owner, a courtesy stop), kept in her state
// dir so a restart doesn't forget it and the panel can say it in one calm line.
//
// agent-pauses.json in the given state dir:
//   { "<agent>": { reason: "", at: <ms epoch>, until: <ms epoch> } }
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
        out[agent] = { reason: String(p.reason || ""), at: Number(p.at) || 0, until: Number(p.until) };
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
export function pauseAgent(dir, agent, { reason = "", until = null, now = Date.now() } = {}) {
  const untilMs = until == null ? now + PAUSE_TTL_MS : Number(until);
  const pauses = readPauses(dir);
  const p = { reason: String(reason || ""), at: now, until: untilMs };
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
export function pauseLine(dir, now = Date.now()) {
  const pauses = activePauses(dir, now);
  const names = Object.keys(pauses);
  if (!names.length) return "";
  const agent = names.reduce((a, b) => (pauses[b].until < pauses[a].until ? b : a));
  const p = pauses[agent];
  const name = agent.charAt(0).toUpperCase() + agent.slice(1);
  const when = `tries again at ${hhmm(p.until)}.`;
  return p.reason ? `${name} paused: said ${p.reason}; ${when}` : `${name} paused; ${when}`;
}
