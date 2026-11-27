// Constance's Devin-slot metric: how full her Devin copy slots stay while a
// goal runs, and why the empty ones sit idle.
//
// sample(state) turns one plain snapshot into a record
//   { t, active, limitPaused, running, ready, inReview, max, cause }
// where filled = running + ready + inReview and `cause` names the dominant
// reason the slots that are NOT filled are empty (null when none are).
// The snapshot is deliberately plain; every field is optional:
//   t            ms epoch (default Date.now())
//   active       bool; else goal.status "running"/"paused" -> true, else true
//                when any job or queued task exists, else false
//   limitPaused  bool; else goal.status "paused", else pace.mode "stop"
//   goal         { status } — "running"/"paused" drive active/limitPaused
//   pace         { mode } — "stop" counts as limit-paused
//   jobs         [{ status, agent?, heldReason?, summary? }] — only jobs whose
//                agent is "devin" (the default; pass agent:"*" for all, or
//                agent:<id>) count: running = status "running", inReview =
//                status "finished" (practice runs excluded, like the board)
//   ready        number or array — queued-ready tasks; else readyTasks array,
//                else queue entries with no/"pending"/"ready" status
//   inReview     number override for the finished-awaiting-review count
//   running      number override for the running count
//   queue        pending task list (also feeds the "empty"/"clash" causes)
//   max          slot count (default 10 — Devin's published copies)
//   ending       true marks leftover idle as the goal winding down
//   causes       explicit idle attribution, instead of inference:
//                a string ("memory"), an array of cause names (one per empty
//                slot), or { cause: slotCount } — the dominant one wins
//
// addSample(dir, rec) appends one JSON line to dir/metric.jsonl;
// readSamples(dir) reads it back, skipping torn last lines.
// summarize(samples, { from, to }) time-weights each sample until the next
// one (gaps capped at 2 minutes), skips inactive and limit-paused spans, and
// returns { filledPct, avgRunning, idleMinutes{...}, activeMinutes, success,
// target: 80, aim: 90 }. filledPct is the share of active time ALL slots were
// filled; avgRunning the time-weighted mean of Devins actually running;
// idleMinutes the slot-minutes empty per cause. With no usable samples it
// returns nulls and note "not available" — never zeros.
// today(dir) is summarize() over today's samples.
import fs from "node:fs";
import path from "node:path";

export const CAUSES = ["planning", "review", "clash", "empty", "ending", "memory", "limits"];
export const SLOTS = 10;
export const TARGET = 80;
export const AIM = 90;
export const MAX_GAP_MS = 2 * 60e3;
const MAX_LINES = 20000;
const MIN_RUNNING = 8;
const PRACTICE = "(practice run";

const isTask = (t) => t !== null && typeof t === "object";
const pendingish = (t) => isTask(t) && (!t.status || t.status === "pending" || t.status === "ready");

// The per-cause slot counts inferred from the snapshot when `causes` isn't
// given. Hard evidence first (held jobs' reasons, flagged clashes, the
// ending flag), then review backlog, then planning, and whatever is left is
// simply an empty queue. `left` shrinks as causes claim empty slots.
function inferCauses(s, { empty, running, ready, inReview, active, limitPaused, jobs, queue }) {
  const c = Object.fromEntries(CAUSES.map((k) => [k, 0]));
  if (empty <= 0) return c;
  if (limitPaused) { c.limits = empty; return c; }
  let left = empty;
  const take = (k, n) => { const d = Math.min(Math.max(0, n), left); c[k] += d; left -= d; };
  for (const j of jobs) {
    if (!isTask(j) || j.status !== "held") continue;
    const r = `${j.heldReason || ""} ${j.reason || ""}`.toLowerCase();
    take(/file|clash|overlap/.test(r) ? "clash" : /limit|cap|copies|not available|reset/.test(r) ? "limits" : "memory", 1);
  }
  take("clash", (Array.isArray(queue) ? queue : []).filter((q) => isTask(q) && (q.clash || q.blocked === "clash")).length);
  if (s.ending === true) take("ending", left);
  take("review", inReview);
  const heldWaiting = jobs.filter((j) => isTask(j) && ["held", "waiting"].includes(j.status)).length;
  if (active && running === 0 && ready === 0 && inReview === 0 && heldWaiting === 0) take("planning", left);
  c.empty = left;
  return c;
}

// The dominant cause for the empty slots: an explicit `causes` wins, else
// the inferred counts; ties break in CAUSES order, "empty" when nothing else
// explains them. null when no slot is empty.
function dominantCause(s, empty, ctx) {
  if (empty <= 0) return null;
  const given = s.causes;
  if (typeof given === "string" && CAUSES.includes(given)) return given;
  if (Array.isArray(given)) {
    const counts = new Map();
    for (const x of given) if (CAUSES.includes(x)) counts.set(x, (counts.get(x) || 0) + 1);
    let best = null;
    for (const k of CAUSES) if ((counts.get(k) || 0) > (counts.get(best) || 0)) best = k;
    if (best) return best;
  } else if (isTask(given)) {
    let best = null, bestN = 0;
    for (const k of CAUSES) {
      const n = Number(given[k]);
      if (Number.isFinite(n) && n > bestN) { bestN = n; best = k; }
    }
    if (best) return best;
  }
  const c = inferCauses(s, ctx);
  let best = CAUSES[0], bestN = -Infinity;
  for (const k of CAUSES) if (c[k] > bestN) { bestN = c[k]; best = k; }
  return bestN > 0 ? best : "empty";
}

// One snapshot -> one record. See the header for the state contract.
export function sample(state = {}) {
  const s = isTask(state) ? state : {};
  const t = Number.isFinite(s.t) ? s.t : Date.now();
  const goal = isTask(s.goal) ? s.goal : null;
  const goalStatus = goal ? String(goal.status || "") : "";
  const max = Number.isFinite(s.max) && s.max > 0 ? s.max : SLOTS;
  const agent = s.agent || "devin";
  const jobs = (Array.isArray(s.jobs) ? s.jobs : []).filter((j) => isTask(j) && (!j.agent || j.agent === agent || agent === "*"));
  const queue = Array.isArray(s.queue) ? s.queue : [];
  const st = (j) => String(j.status || "");

  const running = Number.isFinite(s.running) ? s.running
    : jobs.filter((j) => st(j) === "running").length;
  const ready = Array.isArray(s.ready) ? s.ready.length
    : Number.isFinite(s.ready) ? s.ready
    : Array.isArray(s.readyTasks) ? s.readyTasks.length
    : queue.filter(pendingish).length;
  const inReview = Number.isFinite(s.inReview) ? s.inReview
    : jobs.filter((j) => st(j) === "finished" && !String(j.summary || "").startsWith(PRACTICE)).length;

  const active = typeof s.active === "boolean" ? s.active
    : goalStatus ? goalStatus === "running" || goalStatus === "paused"
    : running + ready + inReview + jobs.filter((j) => ["held", "waiting"].includes(st(j))).length + queue.filter(pendingish).length > 0;
  const limitPaused = typeof s.limitPaused === "boolean" ? s.limitPaused
    : goalStatus ? goalStatus === "paused"
    : Boolean(isTask(s.pace) && s.pace.mode === "stop");

  const filled = running + ready + inReview;
  const empty = Math.max(0, max - filled);
  const cause = dominantCause(s, empty, { empty, running, ready, inReview, active, limitPaused, jobs, queue });
  return { t, active, limitPaused, running, ready, inReview, max, cause };
}

export function metricFile(dir) {
  return path.join(dir, "metric.jsonl");
}

// Append one record as a JSON line; the file is capped at MAX_LINES.
export function addSample(dir, rec) {
  fs.mkdirSync(dir, { recursive: true });
  const f = metricFile(dir);
  fs.appendFileSync(f, JSON.stringify(rec) + "\n");
  const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
  if (lines.length > MAX_LINES) fs.writeFileSync(f, lines.slice(-MAX_LINES).join("\n") + "\n");
  return rec;
}

// The stored records, oldest first; torn or non-object lines are skipped.
export function readSamples(dir) {
  let text;
  try { text = fs.readFileSync(metricFile(dir), "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line);
      if (isTask(s)) out.push(s);
    } catch {}
  }
  return out;
}

const r1 = (x) => Math.round(x * 10) / 10;
const idleNull = () => Object.fromEntries(CAUSES.map((k) => [k, null]));
const NOT_AVAILABLE = { filledPct: null, avgRunning: null, idleMinutes: idleNull(), activeMinutes: null, success: null, target: TARGET, aim: AIM, note: "not available" };

// The metric over a window of records. Each sample's state is weighted until
// the next sample (gap capped at MAX_GAP_MS); inactive and limit-paused spans
// count for nothing. `from`/`to` (ms, optional) filter on s.t. With no
// measurable active time every figure is null and note says "not available".
export function summarize(samples, { from, to } = {}) {
  const rows = (Array.isArray(samples) ? samples : [])
    .filter((s) => isTask(s) && Number.isFinite(s.t)
      && (!Number.isFinite(from) || s.t >= from)
      && (!Number.isFinite(to) || s.t <= to))
    .sort((a, b) => a.t - b.t);
  if (!rows.length) return { ...NOT_AVAILABLE, idleMinutes: idleNull() };

  const idle = Object.fromEntries(CAUSES.map((k) => [k, 0]));
  let activeMs = 0, fullMs = 0, runMs = 0;
  for (let i = 0; i + 1 < rows.length; i++) {
    const s = rows[i];
    const dt = Math.min(Math.max(0, rows[i + 1].t - s.t), MAX_GAP_MS);
    if (!dt || s.active === false || s.limitPaused === true) continue;
    const max = Number.isFinite(s.max) && s.max > 0 ? s.max : SLOTS;
    const running = Number.isFinite(s.running) ? s.running : 0;
    const filled = running
      + (Number.isFinite(s.ready) ? s.ready : 0)
      + (Number.isFinite(s.inReview) ? s.inReview : 0);
    activeMs += dt;
    runMs += running * dt;
    if (filled >= max) fullMs += dt;
    const idleSlots = Math.max(0, max - filled);
    if (idleSlots > 0 && CAUSES.includes(s.cause)) idle[s.cause] += idleSlots * (dt / 60e3);
  }
  if (!activeMs) return { ...NOT_AVAILABLE, idleMinutes: idleNull() };

  const filledPct = (fullMs / activeMs) * 100;
  const avgRunning = runMs / activeMs;
  return {
    filledPct: r1(filledPct),
    avgRunning: r1(avgRunning),
    idleMinutes: Object.fromEntries(CAUSES.map((k) => [k, r1(idle[k])])),
    activeMinutes: r1(activeMs / 60e3),
    success: filledPct >= TARGET && avgRunning >= MIN_RUNNING,
    target: TARGET,
    aim: AIM,
    samples: rows.length,
  };
}

// summarize() over the samples recorded today (local midnight to `now`).
export function today(dir, now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return summarize(readSamples(dir), { from: d.getTime(), to: now });
}
