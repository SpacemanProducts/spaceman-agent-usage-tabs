// constance-failstreak.mjs — repeated failures pause an agent by themselves.
//
// When one agent fails several jobs in a row for the SAME reason (every Kilo
// job failing the free-model check, say), handing it more jobs only burns
// time: after STREAK_LIMIT such failures in a row the agent is paused in
// agent-pauses.json (bin/constance-pauses.mjs, kind FAIL_STREAK) with a plain
// reason, judge() stops picking it, and the Now line says it once:
//   "Kilo Code paused: 3 jobs in a row failed the free-model check."
// A failure for a different reason starts the count over at 1; a later
// success clears the count (and lifts a pause this module made — never one
// another rule made). The streaks live in fail-streaks.json in the state dir:
//   { "<agent>": { key, text, count, at } }
// A missing or malformed file reads as no streaks, never an error.
import fs from "node:fs";
import path from "node:path";
import { pauseAgent, activePauses, clearPause, FAIL_STREAK } from "./constance-pauses.mjs";

export { FAIL_STREAK };

export const STREAK_LIMIT = 3;
// A streak pause lasts this long, then the agent may try again; one more
// failure for the same reason pauses it again at once (the count is kept).
export const STREAK_PAUSE_MS = 6 * 3600e3;

const fileOf = (dir) => path.join(dir, "fail-streaks.json");

function readStreaks(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(fileOf(dir), "utf8"));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

function saveStreaks(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const file = fileOf(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// The reason a finished job failed, as { key, text } — `key` decides "the same
// reason", `text` finishes the sentence "N jobs in a row ...". `kind` is which
// check failed it: "free-model" (kiloPaidVerdict), "judge" (agy's judgeResult;
// `detail` is its why), "guard" (a guardrail violation). Anything else returns null: not counted.
export function failReason(kind, detail = "") {
  if (kind === "free-model") return { key: "free-model", text: "failed the free-model check" };
  if (kind === "guard") return { key: "guard", text: "broke a guardrail" };
  if (kind === "judge") {
    // Digits (counts, codes, times) vary between otherwise identical failures.
    const why = String(detail || "").trim().replace(/\s+/g, " ").slice(0, 80);
    return { key: `judge:${why.toLowerCase().replace(/\d+/g, "#")}`, text: why ? `failed: ${why}` : "failed its run check" };
  }
  return null;
}

// Count one failed job. Returns { count, paused } — paused true when this
// failure reached STREAK_LIMIT and the agent was paused.
export function noteFailure(dir, agent, reason, { now = Date.now(), limit = STREAK_LIMIT } = {}) {
  if (!agent || !reason || !reason.key) return { count: 0, paused: false };
  const all = readStreaks(dir);
  const cur = all[agent];
  const count = cur && cur.key === reason.key ? (Number(cur.count) || 0) + 1 : 1;
  all[agent] = { key: reason.key, text: String(reason.text || ""), count, at: now };
  saveStreaks(dir, all);
  if (count < limit) return { count, paused: false };
  pauseAgent(dir, agent, { reason: `${count} jobs in a row ${reason.text}`, kind: FAIL_STREAK, until: now + STREAK_PAUSE_MS, now });
  return { count, paused: true };
}

// A job came back clean: the count goes to 0 and a streak pause is lifted.
// Returns true when there was anything to clear.
export function noteSuccess(dir, agent, { now = Date.now() } = {}) {
  const all = readStreaks(dir);
  let did = false;
  if (agent in all) { delete all[agent]; saveStreaks(dir, all); did = true; }
  const p = activePauses(dir, now)[agent];
  if (p && p.kind === FAIL_STREAK) did = clearPause(dir, agent) || did;
  return did;
}

export const streakOf = (dir, agent) => readStreaks(dir)[agent] || null;

// One calm line per agent paused by a fail streak, sorted by name:
// "Kilo Code paused: 3 jobs in a row failed the free-model check." [] when none.
export function failStreakLines(dir, names = (id) => id, now = Date.now()) {
  const pauses = activePauses(dir, now);
  const nameOf = (a) => { const n = names(a); return n || a.charAt(0).toUpperCase() + a.slice(1); };
  return Object.keys(pauses).filter((a) => pauses[a].kind === FAIL_STREAK)
    .map((a) => ({ n: nameOf(a), r: pauses[a].reason })).sort((x, y) => (x.n < y.n ? -1 : x.n > y.n ? 1 : 0))
    .map(({ n, r }) => `${n} paused: ${r}.`);
}
