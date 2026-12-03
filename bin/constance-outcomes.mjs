// Constance's outcomes log: an append-only JSON-lines file in her state dir
// (outcomes.jsonl), one line per job that reached an end state. beginGoal calls
// recordOutcomes() before jobs.json drops the finished jobs of the goal that
// just ended, so the scoreboard's Today/This week ranges keep counting them
// after a new goal starts.
//
// Each line: { id, agent, model, result, finishedAt, seconds, tokens, goal, at }.
// result is one of "accepted" | "sent-back" | "failed" (accepted and merged jobs
// are "accepted", sent-back jobs "sent-back", every other end state "failed" —
// including jobs still waiting on a review when the goal ended). seconds,
// tokens and model stay null when the job never recorded them.
//
// A finished goal also leaves one kind:"goal" line — { kind, goalId, finishedAt,
// perPct, tokens, sessionPct, at } — the free agents' tokens per 1% of the
// Lead Chef's session window (goalOutcome below), appended once per goal. Goal
// lines carry no job `id`, so readOutcomes, outcomeToJob and the scoreboard
// never see them as jobs; readGoalOutcomes is their reader.
//
// recordOutcomes is idempotent by job id: a job already logged with the same
// outcome is skipped; a job whose outcome changed gets a newer line appended
// (the log is append-only) and readOutcomes keeps the latest line per id.
// Practice runs are never recorded — the scoreboard never counts them.
//
// Jobs that finished before the log existed are rebuilt only from data that
// proves them: job-log.jsonl finish lines (real start/finish times, agent,
// model, status) and log.jsonl review entries (job id, agent, verdict, time).
// Anything those files don't prove — tokens always, models and run times for
// log-only jobs — stays absent so the scoreboard reports it "not available"
// instead of guessing.
import fs from "node:fs";
import path from "node:path";
import { readLog as readJobLog } from "./constance-joblog.mjs";
import { stateDir as jobsStateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";
import { sessionSpent, readSamples, leverage } from "./constance-leverage.mjs";
import { tokenMeter } from "./constance-tokens.mjs";

export const OUTCOMES_FILE = "outcomes.jsonl";
export const outcomesFile = (stateDir) => path.join(stateDir, OUTCOMES_FILE);
export const JOB_LOG_FILE = "job-log.jsonl";
export const LOG_FILE = "log.jsonl";

// The state dir this Constance's scoreboard reads: the same instance dir the
// store uses (A = the base dir, B/C get -b/-c siblings; anything else = A).
export function defaultStateDir(env = process.env) {
  const base = jobsStateDir(env);
  const inst = INSTANCES.includes(env.CONSTANCE_INSTANCE) ? env.CONSTANCE_INSTANCE : "A";
  return instStateDir(inst, base);
}

const isPractice = (j) => String(j.summary || "").startsWith("(practice run");
const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const firstNum = (...vs) => { for (const v of vs) { const n = num(v); if (n !== null) return n; } return null; };

// Job statuses that mean the job ended one way or another. waiting/held/running
// jobs never ran (or are still running) and are not outcomes.
const ENDED = new Set(["finished", "accepted", "sent back", "stopped", "conflict", "failed", "refused", "merged"]);
const RESULT = { accepted: "accepted", merged: "accepted", "sent back": "sent-back" };

// jobs.json status -> outcome result. accepted/merged count as accepted,
// sent-back as sent-back, everything else that ended as failed.
const resultOf = (status) => RESULT[status] || "failed";

// The outcome line for one jobs.json entry, or null when the job isn't an
// outcome (still waiting/running/held, a practice run, or no id).
function outcomeOf(j, goal) {
  if (!j || j.id == null || isPractice(j) || !ENDED.has(j.status)) return null;
  const finishedAt = firstNum(j.finishedAt, j.endedAt, j.stoppedAt, j.reviewedAt);
  const startedAt = num(j.startedAt);
  const seconds = finishedAt !== null && startedAt !== null && finishedAt >= startedAt ? (finishedAt - startedAt) / 1000 : null;
  const tokens = j.tokens && Number.isFinite(j.tokens.n) ? j.tokens.n : null;
  return {
    id: j.id,
    agent: j.agent || "unknown",
    model: j.model ?? null,
    result: resultOf(j.status),
    finishedAt,
    seconds,
    tokens,
    goal: j.goal ?? (goal && goal.id) ?? null,
  };
}

// The recorded fields that decide whether an existing line already says the
// same thing (`at` is just the write time and never counts).
const sameOutcome = (a, b) =>
  a.id === b.id && a.agent === b.agent && (a.model ?? null) === (b.model ?? null)
  && a.result === b.result && num(a.finishedAt) === num(b.finishedAt)
  && num(a.seconds) === num(b.seconds) && num(a.tokens) === num(b.tokens)
  && (a.goal ?? null) === (b.goal ?? null);

function readLines(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === "object" && !Array.isArray(r)) out.push(r); } catch {}
  }
  return out;
}

// Every outcome on record, one per job id — the latest line wins, so a job
// whose status changed after its first record reads back with the newest
// result. Missing/unreadable file is an empty log, not an error. Goal records
// (kind:"goal", no job id) are skipped here — readGoalOutcomes reads those.
export function readOutcomes(stateDir) {
  const byId = new Map();
  for (const r of readLines(outcomesFile(stateDir))) {
    if (r.id == null) continue;
    byId.set(String(r.id), r);
  }
  return [...byId.values()];
}

// Every goal record on file, one per goalId — the latest line wins, same rule
// as readOutcomes, ordered by finishedAt for the panel's trend line.
export function readGoalOutcomes(stateDir) {
  const byId = new Map();
  for (const r of readLines(outcomesFile(stateDir))) {
    if (!r || r.kind !== "goal" || r.goalId == null) continue;
    byId.set(String(r.goalId), r);
  }
  return [...byId.values()].sort((a, b) => (num(a.finishedAt) ?? 0) - (num(b.finishedAt) ?? 0));
}

// The samples file the live leverage meter writes — the same one statusview's
// leverageFile()/leverageView() reads, so a finished goal's perPct is computed
// from exactly the readings the panel showed while it ran.
const LEVERAGE_SAMPLES = "leverage.jsonl";

// The goal-level line for one ended goal, or null when there is nothing honest
// to record: no id, no finish time (a goal that never really ended), already on
// record, or a practice run (every job a "(practice run" dry run — the
// scoreboard never counts those either). perPct is the free agents' tokens per
// 1% of the Lead Chef's session spent inside the goal's own [startedAt,
// finishedAt] window, computed exactly like the live leverage meter
// (constance-leverage.mjs sessionSpent/readSamples/leverage); it stays null
// when too little of her session was spent to measure. tokens stays null when
// every launched job's count is unknown — the same rule boardView applies.
function goalOutcome(stateDir, g, jobs) {
  if (!g || g.id == null) return null;
  const finishedAt = firstNum(g.finishedAt, g.endedAt, g.stoppedAt);
  if (finishedAt === null) return null;
  const mine = (Array.isArray(jobs) ? jobs : []).filter((j) => j && j.goal === g.id);
  if (mine.length && mine.every(isPractice)) return null;
  for (const r of readLines(outcomesFile(stateDir))) {
    if (r && r.kind === "goal" && String(r.goalId) === String(g.id)) return null;
  }
  const gm = tokenMeter({ jobs, goal: g, records: [] }).goal;
  const tokens = gm && (gm.total > 0 || gm.cantTell === 0) ? gm.total : null;
  const since = num(g.startedAt);
  const samples = readSamples(path.join(stateDir, LEVERAGE_SAMPLES), since)
    .filter((s) => { const at = num(s && s.at); return at !== null && at <= finishedAt; });
  const sessionPct = sessionSpent(samples);
  const perPct = leverage({ tokens, spentPct: sessionPct }).perPct;
  return { kind: "goal", goalId: g.id, finishedAt, perPct, tokens, sessionPct };
}

// Append one outcome line per finished job in `jobs` that isn't already logged
// with the same outcome, plus — once per ended goal — its kind:"goal" record
// (goalOutcome). `goal` is the goal those jobs belonged to (its id is stamped
// on lines whose job doesn't carry one); a still-running/paused goal records
// nothing — its jobs aren't final yet. Returns { added }: every line appended,
// the goal record counting as one.
export function recordOutcomes(stateDir, jobs, goal, now = Date.now()) {
  const g = goal && typeof goal === "object" ? goal : null;
  if (g && ["running", "paused"].includes(g.status)) return { added: 0 };
  const list = Array.isArray(jobs) ? jobs : [];
  const recs = [];
  const seen = new Set();
  for (const j of list) {
    const rec = outcomeOf(j, g);
    if (!rec || seen.has(String(rec.id))) continue;
    seen.add(String(rec.id));
    recs.push(rec);
  }
  const stamp = Number.isFinite(now) ? now : Date.now();
  const existing = new Map(readOutcomes(stateDir).map((o) => [String(o.id), o]));
  const fresh = recs.filter((r) => {
    const prev = existing.get(String(r.id));
    return !prev || !sameOutcome(prev, r);
  });
  const goalLine = goalOutcome(stateDir, g, list);
  if (!fresh.length && !goalLine) return { added: 0 };
  fs.mkdirSync(stateDir, { recursive: true });
  const lines = fresh.map((r) => JSON.stringify({ ...r, at: stamp }) + "\n");
  if (goalLine) lines.push(JSON.stringify({ ...goalLine, at: stamp }) + "\n");
  fs.appendFileSync(outcomesFile(stateDir), lines.join(""));
  return { added: fresh.length + (goalLine ? 1 : 0) };
}

// An outcome line as a jobs.json-shaped entry the scoreboard can tally:
// result -> status (accepted/sent back/failed), seconds -> startedAt so the
// run time is finishedAt - startedAt, tokens -> { n }. Model stays absent
// when unrecorded so the scoreboard's "unknown" row and notes apply.
export function outcomeToJob(o) {
  if (!o || o.id == null || o.kind === "goal") return null;
  const finishedAt = num(o.finishedAt);
  const seconds = num(o.seconds);
  return {
    id: o.id,
    agent: o.agent || "unknown",
    model: o.model ?? undefined,
    goal: o.goal ?? undefined,
    finishedAt,
    startedAt: finishedAt !== null && seconds !== null ? finishedAt - seconds * 1000 : undefined,
    status: o.result === "accepted" ? "accepted" : o.result === "sent-back" ? "sent back" : "failed",
    tokens: Number.isFinite(o.tokens) ? { n: o.tokens } : undefined,
    fromOutcomes: true,
  };
}

// -- rebuild: jobs finished before outcomes.jsonl existed -------------------
// Only data that proves the job get entries; unproven fields stay absent.

// Raw text of a state-dir file, cached by mtime+size so the scoreboard's
// per-render reads don't re-parse an unchanged log.jsonl twice per range.
const textCache = new Map(); // file -> { mtimeMs, size, text }
function readText(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const c = textCache.get(file);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.text;
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  if (textCache.size > 16) textCache.clear();
  textCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

const statusToJobStatus = (result) => (result === "accepted" ? "accepted" : result === "sent-back" ? "sent back" : "failed");

// Job-shaped entries for jobs that provably finished at or after `from`,
// rebuilt from job-log.jsonl finish lines and log.jsonl review entries. Jobs
// already in `exclude` (a Set of string ids — current jobs and recorded
// outcomes) are skipped. Entries carry `recovered: true`; fields the sources
// don't prove (tokens always, model/times for log-only jobs) stay absent.
export function recoveredJobs(stateDir, from = 0, exclude = null) {
  const skip = (id) => exclude && exclude.has(String(id));
  const out = [];
  const seen = new Set();
  const add = (j) => {
    if (!j || j.id == null || seen.has(String(j.id)) || skip(j.id)) return;
    seen.add(String(j.id));
    out.push(j);
  };

  // job-log.jsonl: launch record + folded finish line — real startedAt,
  // finishedAt, agent, model ("unknown" means unrecorded -> absent) and the
  // end status. Only records with a finish time count: a launch record alone
  // proves the job started, not that it finished.
  let records = [];
  try { records = readJobLog(stateDir).records; } catch {}
  for (const r of records) {
    const id = r.id ?? r.jobId;   // an orphan finish line knows only jobId
    const finishedAt = num(r.finishedAt);
    if (id == null || finishedAt === null || finishedAt < from) continue;
    const status = String(r.status || "");
    if (["waiting", "running", "held"].includes(status)) continue;
    const verdict = r.review && typeof r.review === "object" ? r.review.verdict : null;
    const result = status === "accepted" || status === "merged" ? "accepted"
      : status === "sent back" ? "sent-back"
      : verdict === "accept" ? "accepted" : verdict === "send-back" ? "sent-back" : "failed";
    add({
      id,
      agent: r.agent || "unknown",
      model: r.model && r.model !== "unknown" ? r.model : undefined,
      finishedAt,
      startedAt: num(r.startedAt) ?? undefined,
      status: statusToJobStatus(result),
      recovered: true,
    });
  }

  // log.jsonl fallback for jobs job-log never saw finish: a "review" entry
  // proves the job id, its agent, the verdict and when the outcome was
  // recorded. finishedAt is the review time — the earliest proven moment the
  // job's end state was known; there is no proven start or run time, so
  // startedAt/tokens/model stay absent (scoreboard notes say not available).
  // Practice runs get a "practice" log entry and are never counted.
  const text = readText(path.join(stateDir, LOG_FILE));
  if (text !== null) {
    const practiceIds = new Set();
    const reviews = new Map(); // job id -> latest review entry in range
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== "object") continue;
      if (e.kind === "practice" && e.job != null) practiceIds.add(String(e.job));
      else if (e.kind === "review" && (e.verdict === "accept" || e.verdict === "send-back") && e.job != null) {
        const at = num(e.at);
        if (at === null || at < from) continue;
        const k = String(e.job);
        const prev = reviews.get(k);
        if (!prev || at >= prev.at) reviews.set(k, { job: e.job, agent: e.agent, at, verdict: e.verdict });
      }
    }
    for (const v of reviews.values()) {
      if (practiceIds.has(String(v.job))) continue;
      add({
        id: v.job,
        agent: v.agent || "unknown",
        finishedAt: v.at,
        status: v.verdict === "accept" ? "accepted" : "sent back",
        recovered: true,
      });
    }
  }
  return out;
}
