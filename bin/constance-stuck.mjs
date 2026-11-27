// Stuck detection for a running job. A job is stuck when it has run more than
// twice its agent's usual time (the scorecard's average, floored at MIN_EXPECTED_MS
// so one quick job doesn't make every later one look stuck), or when it shows no
// file changes and no log output for IDLE_MS. A stuck card turns orange in her
// panel and offers "Give it to Opus"; the owner gets one silent notification per job.
// Pure helpers plus a cheap activity fingerprint; bin/constance.mjs runs them on sweep.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { safeGit } from "./constance-git.mjs";

export const IDLE_MS = 15 * 60e3;
export const MIN_EXPECTED_MS = 5 * 60e3;
export const CHECK_GAP_MS = 30e3;

const mins = (ms) => {
  const m = Math.round(ms / 60e3);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
};

// The expected run time from a scorecard row ({ avgMs }), or null when the agent has no timed job yet.
export function expectedMs(row, floor = MIN_EXPECTED_MS) {
  const ms = Number(row?.avgMs);
  return Number.isFinite(ms) && ms > 0 ? Math.max(ms, floor) : null;
}

// { stuck, reason } for one running job. `activityAt` is when its files or log last changed
// (falls back to its start); `expected` is expectedMs() or null.
export function stuckCheck(job, { now = Date.now(), expected = null, activityAt = 0, idleMs = IDLE_MS } = {}) {
  if (!job || job.status !== "running" || !(job.startedAt > 0)) return { stuck: false, reason: "" };
  const ran = now - job.startedAt;
  if (expected && ran > 2 * expected) return { stuck: true, kind: "slow", reason: `running ${mins(ran)}, more than twice its usual ${mins(expected)}` };
  const last = Math.max(job.startedAt, Number(activityAt) || 0);
  if (now - last >= idleMs) return { stuck: true, kind: "idle", reason: `no file changes and no log output for ${mins(now - last)}` };
  return { stuck: false, reason: "" };
}

// A fingerprint of what the job visibly did: HEAD, the changed paths and their mtimes
// (so a file edited again counts), and the log's size. Anything unreadable just drops out.
export function activitySignature(dir, logFile = "") {
  const h = createHash("sha1");
  // --no-optional-locks: a plain `git status` may refresh the index under index.lock, which would
  // race the worker's own commit or a self-merge's rebase in the same worktree.
  const git = (...a) => safeGit(dir, ["--no-optional-locks", ...a], { timeout: 10e3 });
  const head = git("rev-parse", "HEAD");
  h.update(head.status === 0 ? head.stdout : "");
  const st = git("status", "--porcelain=v1", "-z", "--untracked-files=all");
  if (st.status === 0) {
    for (const entry of st.stdout.split("\0").filter(Boolean)) {
      const p = entry.slice(3);
      if (p.startsWith(".constance/")) continue;
      let m = 0; try { m = fs.statSync(path.join(dir, p)).mtimeMs; } catch {}
      h.update(`${entry}:${m}\n`);
    }
  }
  if (logFile) { try { h.update(`log:${fs.statSync(logFile).size}`); } catch {} }
  return h.digest("hex");
}

// Next activity record for a job: { sig, at, checkedAt }. `at` moves only when the signature changed.
export function observe(prev, sig, now = Date.now()) {
  if (!prev || !prev.sig) return { sig, at: now, checkedAt: now };
  return { sig, at: prev.sig === sig ? prev.at : now, checkedAt: now };
}

export const dueForCheck = (activity, now = Date.now(), gap = CHECK_GAP_MS) => !activity || now - (activity.checkedAt || 0) >= gap;

// ---------------------------------------------------------------- history-based limits and quieter alarms
// The floors above flag too eagerly: last goal every one of 18 warnings was false
// (each job finished by itself). Limits now come from the agent's own job history
// (scorecard `recent` entries or any list of past jobs), and the owner is only
// told when it is likely real: quiet AND slow together, or the process is gone
// without a done file.
export const MIN_HISTORY = 5;
export const QUIET_FLOOR_MS = IDLE_MS;              // 15 min
export const DEVIN_QUIET_FLOOR_MS = 45 * 60e3;      // Devin's quiet floor is higher

// Nearest-rank percentile of a list of positive millisecond values (0 when empty).
export function p90(values) {
  const v = (Array.isArray(values) ? values : []).map(Number).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.ceil(0.9 * v.length) - 1] : 0;
}

const posMs = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };

// Normalizes the accepted history shapes into { durations, quietGaps } (ms lists):
// a list of numbers, scorecard `recent`-style objects ({ ms, quietMs? }), job-like
// objects ({ startedAt, finishedAt, quietMs? }), or { durations, quietGaps } /
// a scorecard row ({ avgMs, recent }) / a whole scorecard card ({ agents }).
function historyOf(agent, history) {
  let h = history;
  if (h && !Array.isArray(h) && h.agents && typeof h.agents === "object") h = h.agents?.[agent];
  const durations = [], quietGaps = [];
  const push = (ms, q) => { const m = posMs(ms); if (m) durations.push(m); const qq = posMs(q); if (qq) quietGaps.push(qq); };
  if (Array.isArray(h)) {
    for (const x of h) {
      if (typeof x === "number") push(x);
      else if (x && typeof x === "object") {
        const fin = posMs(x.finishedAt), start = posMs(x.startedAt);
        const ms = posMs(x.ms) ?? (fin && start && fin > start ? fin - start : null);
        push(ms, x.quietMs);
      }
    }
  } else if (h && typeof h === "object") {
    for (const x of h.durations || []) { const ms = posMs(x); if (ms) durations.push(ms); }
    for (const x of h.quietGaps || []) { const q = posMs(x); if (q) quietGaps.push(q); }
    for (const r of h.recent || []) if (r && typeof r === "object") push(posMs(r.ms), r.quietMs);
  }
  return { durations, quietGaps, avgMs: posMs(h?.avgMs) };
}

// { slowMs, quietMs, jobs } for one agent. slowMs = max(p90 duration * 1.5, 2x avg);
// quietMs = max(p90 quiet gap, 15 min), 45 min for devin. Under MIN_HISTORY jobs the
// current floors apply (2x the scorecard average floored at MIN_EXPECTED_MS, IDLE_MS).
// slowMs/quietMs are null when there is nothing to base them on.
export function limitsFor(agent, history, { avgMs } = {}) {
  const { durations, quietGaps, avgMs: rowAvg } = historyOf(agent, history);
  const jobs = durations.length;
  const avg = jobs ? durations.reduce((a, b) => a + b, 0) / jobs : (avgMs ?? rowAvg);
  const quietFloor = /^devin/i.test(String(agent ?? "")) ? DEVIN_QUIET_FLOOR_MS : QUIET_FLOOR_MS;
  const quietMs = jobs >= MIN_HISTORY ? Math.max(p90(quietGaps), quietFloor) : quietFloor;
  let slowMs = null;
  if (jobs >= MIN_HISTORY) slowMs = Math.max(p90(durations) * 1.5, 2 * avg);
  else if (avg) slowMs = 2 * Math.max(avg, MIN_EXPECTED_MS);
  return { slowMs, quietMs, jobs };
}

// assessJob(): the low-noise check for one running job. Same guards as stuckCheck
// (running with a start). Returns { stuck, quiet, slow, gone, notify, reason }:
//   quiet  - no file change and no log output for quietMs (limits.quietMs or IDLE_MS)
//   slow   - running longer than slowMs (limits.slowMs, or 2x `expected`)
//   gone   - the process is gone and no done file exists
//   stuck  - any of the three (what the card shows)
//   notify - only the likely-real cases: quiet AND slow together, or gone
export function assessJob(job, { now = Date.now(), limits = null, expected = null, activityAt = 0, quietMs, slowMs, procAlive = true, doneFile = false } = {}) {
  if (!job || job.status !== "running" || !(job.startedAt > 0)) return { stuck: false, quiet: false, slow: false, gone: false, notify: false, reason: "" };
  const ran = now - job.startedAt;
  const qMs = quietMs ?? limits?.quietMs ?? IDLE_MS;
  const sMs = slowMs ?? limits?.slowMs ?? (expected ? 2 * expected : null);
  const last = Math.max(job.startedAt, Number(activityAt) || 0);
  const quietFor = now - last;
  const quiet = quietFor >= qMs;
  const slow = sMs != null && ran > sMs;
  const gone = procAlive === false && !doneFile;
  const parts = [];
  if (quiet) parts.push(`quiet for ${mins(quietFor)}`);
  if (slow) parts.push(`running ${mins(ran)}, over its usual ${mins(sMs)}`);
  if (gone) parts.push("process gone and no done file");
  return { stuck: quiet || slow || gone, quiet, slow, gone, notify: (quiet && slow) || gone, reason: parts.join("; ") };
}

// Marks a job finished the way the sweep does: status/finishedAt set, the stuck
// flag and activity record cleared (requirement: the flag clears when it finishes).
export function finishJob(job, { now = Date.now(), doneFile = true } = {}) {
  if (!job) return job;
  job.status = "finished";
  job.finishedAt = now;
  job.doneSource = doneFile ? "done-file" : "exit";
  delete job.stuck;
  delete job.activity;
  return job;
}

// A flagged job that later finished by itself with a done file is a false alarm.
// "By itself" excludes jobs Opus took over (handedFrom) and jobs that were stopped;
// the done file must be the finish source (doneSource/source "done-file", or the
// doneFile/done markers a caller may set).
export function finishedByItself(j) {
  if (!j || j.status !== "finished" || j.handedFrom || j.stoppedAt) return false;
  const src = j.doneSource || j.source || "";
  return src === "done-file" || j.doneFile === true || j.done === true;
}

// How many jobs in the list were false alarms. Each job id counts once.
export function falseAlarms(jobs) {
  const seen = new Set();
  let n = 0;
  for (const j of jobs || []) {
    if (!j || j.id == null || seen.has(j.id)) continue;
    if (!(j.stuck || j.stuckFalseAlarm) || !finishedByItself(j)) continue;
    seen.add(j.id); n++;
  }
  return n;
}

// Records that a stuck flag turned out to be false: stamps the job so falseAlarms()
// counts it even after `stuck` is cleared, and clears the flag itself. Returns the job.
export function recordFalseAlarm(job, now = Date.now()) {
  if (!job) return job;
  job.stuckFalseAlarm = { at: now };
  delete job.stuck;
  return job;
}
