// Constance's Devin-slot sampler: records the raw slot state once per sweep
// so the Devin metric can be scored after the fact instead of guessed live.
// Each record is one compact JSON line in dir/slots.jsonl.
//
// sample(state) turns one plain snapshot into a record; every field is
// optional:
//   now              ms epoch (default Date.now())
//   running          Devin copies actually running
//   readyQueued      ready tasks waiting for a slot
//   inReview         finished jobs waiting on review
//   poolMax          slot count (default: Devin's copy ceiling, copiesFor("devin"))
//   constanceRunning bool — she is still working the goal
//   limitPaused      bool — a limit wall paused the goal
//   idleCauses       { planning, review, fileClash, emptyQueue, ending,
//                     memory, limits } — slot counts per idle cause; only
//                     nonzero entries are stored, under `idle`
// False booleans and an empty idle map are omitted to keep the line small.
//
// append(dir, rec) adds one JSON line, skipping a record identical to the
// last one except its time, and caps the file at 20000 lines.
// read(dir, {since, until}) reads it back oldest-first, skipping broken
// lines and records outside the optional ms window (both ends inclusive).
// intervals(records) pairs each sample with the next: the sample's state
// holds until the next sample's time, but a gap over 5 minutes is emitted as
// a separate { from, to, record: null } span — unknown time is counted as
// unknown, never filled with the stale state.
import fs from "node:fs";
import path from "node:path";
import { copiesFor } from "./constance-ramp.mjs";

export const MAX_LINES = 20000;
export const MAX_GAP_MS = 5 * 60e3;
export const CAUSES = ["planning", "review", "fileClash", "emptyQueue", "ending", "memory", "limits"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v, d = 0) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : d);

// Key-order-independent JSON, for the "same except time" comparison.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
const stripT = ({ t, ...rest }) => rest;

// One snapshot -> one compact record. See the header for the contract.
export function sample(state = {}) {
  const s = isObj(state) ? state : {};
  const rec = {
    t: Number.isFinite(s.now) ? s.now : Date.now(),
    running: count(s.running),
    ready: count(s.readyQueued),
    review: count(s.inReview),
    max: Number.isFinite(s.poolMax) && s.poolMax > 0 ? s.poolMax : copiesFor("devin"),
  };
  if (s.constanceRunning === true) rec.constance = true;
  if (s.limitPaused === true) rec.paused = true;
  const idle = {};
  const given = isObj(s.idleCauses) ? s.idleCauses : {};
  for (const k of CAUSES) {
    const n = count(given[k]);
    if (n > 0) idle[k] = n;
  }
  if (Object.keys(idle).length) rec.idle = idle;
  return rec;
}

export function slotsFile(dir) {
  return path.join(dir, "slots.jsonl");
}

// Append one record as a JSON line; a record identical to the last stored
// one except its time is skipped, and the file is capped at MAX_LINES.
export function append(dir, rec) {
  fs.mkdirSync(dir, { recursive: true });
  const f = slotsFile(dir);
  const last = read(dir).at(-1);
  if (last && canon(stripT(last)) === canon(stripT(rec))) return rec;
  fs.appendFileSync(f, JSON.stringify(rec) + "\n");
  const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
  if (lines.length > MAX_LINES) fs.writeFileSync(f, lines.slice(-MAX_LINES).join("\n") + "\n");
  return rec;
}

// The stored records, oldest first; torn or non-object lines are skipped,
// as are records without a finite t or outside the since/until window.
export function read(dir, { since, until } = {}) {
  let text;
  try { text = fs.readFileSync(slotsFile(dir), "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (!isObj(r) || !Number.isFinite(r.t)) continue;
      if (Number.isFinite(since) && r.t < since) continue;
      if (Number.isFinite(until) && r.t > until) continue;
      out.push(r);
    } catch {}
  }
  return out;
}

// Each sample holds until the next sample's time. A gap over MAX_GAP_MS is
// split: the sample covers only the first MAX_GAP_MS, and the rest is
// emitted as { from, to, record: null } — unknown, never filled. Records are
// sorted by t; the last sample has no successor and yields no interval.
export function intervals(records) {
  const rows = (Array.isArray(records) ? records : [])
    .filter((r) => isObj(r) && Number.isFinite(r.t))
    .sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    const from = rows[i].t;
    const next = rows[i + 1].t;
    if (next <= from) continue;
    const hold = Math.min(next - from, MAX_GAP_MS);
    out.push({ from, to: from + hold, record: rows[i] });
    if (next - from > MAX_GAP_MS) out.push({ from: from + hold, to: next, record: null });
  }
  return out;
}
