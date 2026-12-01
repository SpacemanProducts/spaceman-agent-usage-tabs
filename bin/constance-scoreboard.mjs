// Constance's scoreboard: per-agent (and per-agent+model) job outcomes over a
// range — this goal, today, or this week — computed straight from jobs.json
// entries. Pure functions with injected inputs (jobs, now, tz); the board calls
// it with the jobs the store already read. Practice jobs never count.
//
// Today and This week also count the outcomes log (constance-outcomes.mjs):
// beginGoal deletes a finished goal's jobs from jobs.json when the next goal
// starts, so without the log a new goal would erase the old one's scores. For
// each clock range the tally is jobs.json entries plus outcome lines plus
// jobs rebuilt from the state dir's proving files (job-log.jsonl finish lines,
// log.jsonl review entries), deduped by job id — jobs.json wins, then the
// outcomes log, then the rebuild. Fields the sources don't prove stay absent
// so the honest "not available" notes apply instead of guesses.
//
// Honest numbers: a metric that can't be computed for even one job in a row
// (tokens or time missing on some job, model unrecorded) is reported as null
// with a "<field> not available for N jobs" note — never silently zeroed.
import { readOutcomes, recoveredJobs, outcomeToJob, defaultStateDir } from "./constance-outcomes.mjs";

export const RANGES = ["goal", "today", "week"];
export const RANGE_LABELS = { goal: "This goal", today: "Today", week: "This week" };
export const rangeLabel = (range) => RANGE_LABELS[range] || String(range || "");

const DAY = 864e5;
const isPractice = (j) => String(j.summary || "").startsWith("(practice run");

// The wall-clock date/time `at` falls on in `tz` (IANA name; undefined = the
// process's own zone). Cached formatters keep this cheap.
const dtfs = new Map();
function wallParts(tz, at) {
  if (!tz) {
    const d = new Date(at);
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), wd: d.getDay(), hh: d.getHours(), mm: d.getMinutes(), ss: d.getSeconds() };
  }
  let f = dtfs.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" });
    dtfs.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  return {
    y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute, ss: +p.second,
    wd: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday],
  };
}

// The instant of local midnight on wall date (y, m, d) in `tz`. Two offset
// passes absorb a DST change between the guess and the real midnight.
function zonedMidnight(tz, y, m, d) {
  if (!tz) return new Date(y, m - 1, d).getTime();
  const guess = Date.UTC(y, m - 1, d);
  const offset = (t) => {
    const w = wallParts(tz, t);
    return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss) - t;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

// The start of the range in ms, or null for "goal" (a goal's jobs all belong
// to it; there is no clock window). `now`/`tz` are injected for tests.
export function rangeStart(range, { goalId, now = Date.now(), tz } = {}) {
  if (range === "goal") return null;
  const w = wallParts(tz, now);
  if (range === "today") return zonedMidnight(tz, w.y, w.m, w.d);
  if (range === "week") {
    // Monday 00:00 local: back up (wd+6)%7 calendar days from today's date.
    const mon = new Date(Date.UTC(w.y, w.m - 1, w.d) - ((w.wd + 6) % 7) * DAY);
    return zonedMidnight(tz, mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate());
  }
  return null;
}

// When a job counts as "in" a clock range: its last known moment — finish,
// stop, start, or creation — whichever exists. A job still running counts by
// when it started.
const jobWhen = (j) => [j.finishedAt, j.stoppedAt, j.startedAt, j.createdAt].find((t) => Number.isFinite(t));

export function inRange(j, opts = {}) {
  const range = opts.range || "goal";
  if (range === "goal") return !j.goal || j.goal === opts.goalId;
  const from = rangeStart(range, opts);
  const when = jobWhen(j);
  return from !== null && Number.isFinite(when) && when >= from;
}

// Jobs that belong to the scoreboard for these options: practice runs out,
// the range applied.
export function scoreboardJobs(jobs, opts = {}) {
  const range = opts.range || "goal";
  if (!RANGES.includes(range)) throw new Error(`unknown scoreboard range: ${range}`);
  return (Array.isArray(jobs) ? jobs : []).filter((j) => j && !isPractice(j) && inRange(j, { ...opts, range }));
}

// The jobs a clock range (today/week) counts beyond jobs.json: outcome lines
// from constance-outcomes.mjs plus jobs rebuilt from the state dir's proving
// files, deduped by id against `jobs` and each other (jobs.json first, then
// outcomes, then the rebuild — earlier sources win). `opts.stateDir` picks the
// state dir (default: this Constance instance's); `opts.extraJobs` injects the
// combined list directly for tests. A missing state dir yields nothing.
function clockExtras(jobs, opts, from) {
  if (opts.extraJobs !== undefined) return Array.isArray(opts.extraJobs) ? opts.extraJobs : [];
  const dir = opts.stateDir || defaultStateDir();
  const seen = new Set();
  for (const j of Array.isArray(jobs) ? jobs : []) if (j && j.id != null) seen.add(String(j.id));
  const out = [];
  const take = (list) => {
    for (const j of list) {
      if (!j || j.id == null || seen.has(String(j.id))) continue;
      seen.add(String(j.id));
      out.push(j);
    }
  };
  take(readOutcomes(dir).map(outcomeToJob).filter(Boolean));
  take(recoveredJobs(dir, from ?? 0, seen));
  return out;
}

// One row's counts. `key(j)` picks the model label; agent rows pass null and
// get model: null ("all models"), per-model rows get the model string or
// "unknown" when the job never recorded one.
function tally(list, modelOf) {
  const row = { jobs: 0, accepted: 0, sentBack: 0, timeMs: 0, timeMissing: 0, tokens: 0, tokensMissing: 0 };
  for (const j of list) {
    row.jobs += 1;
    if (j.status === "accepted") row.accepted += 1;
    else if (j.status === "sent back") row.sentBack += 1;
    const span = Number.isFinite(j.startedAt) && Number.isFinite(j.finishedAt) && j.finishedAt >= j.startedAt ? j.finishedAt - j.startedAt : null;
    if (span === null) row.timeMissing += 1; else row.timeMs += span;
    const n = j.tokens && Number.isFinite(j.tokens.n) ? j.tokens.n : null;
    if (n === null) row.tokensMissing += 1; else row.tokens += n;
  }
  return row;
}

function toRow(agent, model, t, modelMissing = 0) {
  const row = {
    agent, model,
    jobs: t.jobs, accepted: t.accepted, sentBack: t.sentBack,
    timeMs: t.timeMissing ? null : t.timeMs,
    tokens: t.tokensMissing ? null : t.tokens,
    notes: [],
  };
  if (t.timeMissing) row.notes.push(`timeMs not available for ${t.timeMissing} job${t.timeMissing === 1 ? "" : "s"}`);
  if (t.tokensMissing) row.notes.push(`tokens not available for ${t.tokensMissing} job${t.tokensMissing === 1 ? "" : "s"}`);
  if (modelMissing) row.notes.push(`model not available for ${modelMissing} job${modelMissing === 1 ? "" : "s"}`);
  return row;
}

const byJobsThenName = (a, b) => b.jobs - a.jobs || (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0)
  || String(a.model || "").localeCompare(String(b.model || ""));

// The scoreboard for a range: one row per agent (model: null = all its
// models) followed by one row per agent+model pair, agents busiest first.
// `totals` counts every in-range job once, with the same null-with-note rule.
export function scoreboard(jobs, opts = {}) {
  const range = opts.range || "goal";
  if (!RANGES.includes(range)) throw new Error(`unknown scoreboard range: ${range}`);
  let list = scoreboardJobs(jobs, { ...opts, range });
  if (range !== "goal") {
    const extras = clockExtras(jobs, opts, rangeStart(range, opts));
    if (extras.length) list = list.concat(scoreboardJobs(extras, { ...opts, range }));
  }
  const agents = new Map(); // agent -> { all: [], models: Map<key, jobs> }
  for (const j of list) {
    const agent = String(j.agent || "unknown");
    let a = agents.get(agent);
    if (!a) agents.set(agent, (a = { all: [], models: new Map() }));
    a.all.push(j);
    const key = typeof j.model === "string" && j.model ? j.model : null;
    if (!a.models.has(key)) a.models.set(key, []);
    a.models.get(key).push(j);
  }
  // One block per agent, busiest first: the all-models row, then its
  // agent+model rows. A job with no recorded model lands in an "unknown"
  // row whose note says the model wasn't recorded — never guessed.
  const blocks = [...agents.entries()].map(([agent, a]) => {
    const agentRow = toRow(agent, null, tally(a.all));
    const modelRows = [...a.models.entries()].map(([model, ms]) =>
      toRow(agent, model === null ? "unknown" : model, tally(ms), model === null ? ms.length : 0))
      .sort(byJobsThenName);
    return { agent, agentRow, modelRows, jobs: a.all.length };
  }).sort(byJobsThenName);
  const rows = [];
  for (const b of blocks) { rows.push(b.agentRow); rows.push(...b.modelRows); }
  return {
    range,
    from: rangeStart(range, opts),
    rows,
    totals: toRow(null, null, tally(list)),
  };
}

// Installed agents that ran no jobs in the range, each with the plain reason
// it sits idle (the `reasons` map, e.g. agent id -> "interactive only: no
// headless mode"). `installed` may be ids or objects with id/agent; `jobs`
// are filtered by the same range options as scoreboard(). The board shows
// these as idle instead of giving them a scoreboard row.
export function idleAgents(installed, jobs, reasons = {}, opts = {}) {
  const ran = new Set(scoreboardJobs(jobs, opts).map((j) => String(j.agent || "unknown")));
  const reason = (id) => {
    const r = reasons instanceof Map ? reasons.get(id) : reasons && reasons[id];
    return typeof r === "string" && r ? r : "unknown";
  };
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(installed) ? installed : []) {
    const id = typeof a === "string" ? a : String((a && (a.id || a.agent)) || "");
    if (!id || ran.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ agent: id, reason: reason(id) });
  }
  return out;
}
