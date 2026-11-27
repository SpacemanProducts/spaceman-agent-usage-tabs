// Constance's per-goal productivity record: one small productivity-<goalId>.json
// in the state dir with the real numbers of a finished goal — nothing guessed.
// A number that isn't known is null and listed in `missing`; the file never
// carries placeholders.
//
// build(inputs) gathers the numbers the caller already has:
//   jobs            this goal's job records (status, startedAt/finishedAt, agent, tokens)
//   durationMs      the goal's wall time; when absent it is the jobs' own span
//   devinMetric     summarize() output of bin/constance-devinmetric.mjs, passed through
//   idleCauses      the idle-cause summary, passed through
//   devinTokens     explicit Devin token total; else summed from Devin jobs' tokens
//   freeTokens      free-agent tokens the goal burned
//   sessionPct      her Claude session window spent, in percent
//   steps           Lead Chef steps the goal ran
//   claudeLogs      array (or single string via `claudeLog`) of claude CLI stdout in
//                   --output-format json / stream-json, for Lead Chef token parsing
//   stuckAlarms     stuck-alarm records; those flagged falseAlarm/false count
//
// freeTokensPerPct uses FREE_TOKENS_TARGET (10M per 1%, raised from 5M). Every
// text the module emits carries ACCOUNT_NOTE: the session % is the whole
// account's Claude use, the owner's own included — it is never "Constance only".
import fs from "node:fs";
import path from "node:path";

export const FREE_TOKENS_TARGET = 10e6;   // free tokens per 1% of session
export const ACCOUNT_NOTE =
  "Session % is the whole Claude account's use — the owner's own Claude use counts too, not just Constance's.";
const SAME_EPS = 0.01;                    // |diff| <= 1% of prevAvg counts as "same"

const num = (v) => (Number.isFinite(v) ? v : null);
const tokensOf = (t) => num(t) ?? (t && Number.isFinite(t.n) ? t.n : null);

// ---------------------------------------------------------------- claude usage

// Sum the usage blocks of claude --output-format json / stream-json text.
// Stream-json carries one usage per assistant message plus a result total; the
// assistant messages are the real per-call numbers, so they win when present.
// Returns { runs, input, output, cacheRead, cacheWrite, total } — all real
// sums, 0 when the text had no usable usage (caller decides if that's "none").
export function parseClaudeUsage(texts) {
  const list = Array.isArray(texts) ? texts : texts == null ? [] : [texts];
  const total = { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const blank = () => ({ runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
  const add = (u, into) => {
    const g = (k) => (Number.isFinite(u[k]) && u[k] >= 0 ? u[k] : 0);
    const input = g("input_tokens"), output = g("output_tokens");
    const cr = g("cache_read_input_tokens"), cw = g("cache_creation_input_tokens");
    if (!(input + output + cr + cw)) return;
    into.runs += 1;
    into.input += input; into.output += output; into.cacheRead += cr; into.cacheWrite += cw;
    into.total += input + output + cr + cw;
  };
  const merge = (from, into) => {
    for (const k of ["runs", "input", "output", "cacheRead", "cacheWrite", "total"]) into[k] += from[k];
  };
  for (const text of list) {
    if (typeof text !== "string" || !text.trim()) continue;
    const objs = [];
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      try { objs.push(JSON.parse(t)); } catch {}
    }
    if (!objs.length) { try { objs.push(JSON.parse(text)); } catch {} }
    // Per text: assistant-message usages are the real per-call numbers and win
    // over that text's own result/other totals (which would double-count).
    const msg = blank(), other = blank();
    for (const o of objs) {
      if (!o || typeof o !== "object") continue;
      if (o.type === "assistant" && o.message && typeof o.message === "object") {
        if (o.message.usage) add(o.message.usage, msg);
      } else if (o.usage && typeof o.usage === "object") {
        add(o.usage, other);
      }
    }
    merge(msg.runs ? msg : other, total);
  }
  return total;
}

// ---------------------------------------------------------------- build

const isSentBack = (j) =>
  j && (j.status === "sent back" || j.verdict === "send-back" || j.verdict === "sent back" || j.status === "send-back");
const isFalseAlarm = (a) =>
  !!a && (a.falseAlarm === true || a.false === true || a.wasFalseAlarm === true || a.outcome === "false");

// jobsPerHour's clock: the goal's durationMs, else the span its jobs covered.
function hoursOf(jobs, durationMs) {
  if (Number.isFinite(durationMs) && durationMs > 0) return durationMs / 3600e3;
  const times = (jobs || []).flatMap((j) => [j && j.startedAt, j && (j.finishedAt || j.stoppedAt || j.at)].filter(Number.isFinite));
  if (times.length >= 2 && Math.max(...times) > Math.min(...times)) return (Math.max(...times) - Math.min(...times)) / 3600e3;
  return null;
}

export function build(inputs = {}) {
  const jobs = Array.isArray(inputs.jobs) ? inputs.jobs : null;
  const ran = jobs ? jobs.filter((j) => j && Number.isFinite(j.startedAt)) : [];
  const hours = jobs ? hoursOf(jobs, inputs.durationMs) : null;
  const jobsPerHour = hours ? ran.length / hours : null;

  const usage = inputs.claudeLogs != null || inputs.claudeLog != null
    ? parseClaudeUsage(inputs.claudeLogs ?? inputs.claudeLog)
    : null;
  const steps = num(inputs.steps);
  const freeTokens = num(inputs.freeTokens);
  const sessionPct = num(inputs.sessionPct);

  // Devin tokens: an explicit total wins; else the Devin jobs' own counts —
  // a goal with Devin jobs that reported no tokens is "can't tell", not 0.
  let devinTokens = num(inputs.devinTokens);
  if (devinTokens === null && jobs) {
    const devins = jobs.filter((j) => j && j.agent === "devin");
    if (!devins.length) devinTokens = 0;
    else if (devins.every((j) => tokensOf(j.tokens ?? j.tokenCount) !== null))
      devinTokens = devins.reduce((n, j) => n + tokensOf(j.tokens ?? j.tokenCount), 0);
  }

  const alarms = inputs.stuckAlarms;
  const stuckFalseAlarms = typeof alarms === "number" && Number.isFinite(alarms)
    ? alarms
    : Array.isArray(alarms) ? alarms.filter(isFalseAlarm).length : null;

  const record = {
    goalId: inputs.goalId ?? null,
    at: num(inputs.at) ?? Date.now(),
    durationMs: num(inputs.durationMs),
    jobsPerHour: jobsPerHour === null || !Number.isFinite(jobsPerHour) ? null : jobsPerHour,
    jobsSentBack: jobs ? jobs.filter(isSentBack).length : null,
    devinTokens,
    leadChef: usage
      ? { ...usage, steps, perStep: usage.total != null && steps && steps > 0 ? usage.total / steps : null }
      : null,
    freeTokensPerPct: freeTokens !== null && sessionPct !== null && sessionPct > 0 ? freeTokens / sessionPct : null,
    stuckFalseAlarms,
    devinMetric: inputs.devinMetric && typeof inputs.devinMetric === "object" ? inputs.devinMetric : null,
    idleCauses: inputs.idleCauses ?? null,
    freeTokensTarget: FREE_TOKENS_TARGET,
    note: ACCOUNT_NOTE,
    missing: [],
  };
  for (const k of ["jobsPerHour", "jobsSentBack", "devinTokens", "freeTokensPerPct", "stuckFalseAlarms"]) {
    if (record[k] === null) record.missing.push(k);
  }
  if (record.leadChef === null || record.leadChef.perStep === null) record.missing.push("leadChefPerStep");
  return record;
}

// ---------------------------------------------------------------- storage

const safeId = (id) => String(id ?? "goal").replace(/[^\w.-]+/g, "_");
export const productivityFile = (dir, goalId) => path.join(dir, `productivity-${safeId(goalId)}.json`);

// Write the record; returns the file path.
export function save(dir, record) {
  fs.mkdirSync(dir, { recursive: true });
  const file = productivityFile(dir, record && record.goalId);
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  return file;
}

// The newest `n` productivity records in dir (oldest file name is the tiebreak),
// newest first. Broken files are skipped.
export function lastN(dir, n = 5) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!/^productivity-.+\.json$/.test(name)) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (r && typeof r === "object") out.push(r);
    } catch {}
  }
  out.sort((a, b) => (num(b.at) ?? 0) - (num(a.at) ?? 0));
  return out.slice(0, Math.max(0, n));
}

// ---------------------------------------------------------------- compare

// Per-number comparison of `record` against the last few records. Only numbers
// count (devinMetric/idleCauses are objects and stay out). Direction says which
// way is better: counts of waste (sent back, false alarms, Lead Chef tokens per
// step) improve when they fall; output (jobs/hour, Devin tokens, free tokens per
// 1%) improves when it rises. Only same-goal records feed the previous average.
const METRICS = [
  ["jobsPerHour", "higher"],
  ["jobsSentBack", "lower"],
  ["devinTokens", "higher"],
  ["leadChefPerStep", "lower"],
  ["freeTokensPerPct", "higher"],
  ["stuckFalseAlarms", "lower"],
];
const valueOf = (r, key) => (key === "leadChefPerStep" ? r.leadChef && num(r.leadChef.perStep) : num(r[key]));

export function compare(record, last5 = []) {
  const prev = (Array.isArray(last5) ? last5 : []).filter((r) =>
    r && typeof r === "object" && (record.goalId == null || r.goalId === record.goalId));
  const metrics = {};
  for (const [key, dir] of METRICS) {
    const value = valueOf(record, key);
    const past = prev.map((r) => valueOf(r, key)).filter((v) => v !== null);
    const prevAvg = past.length ? past.reduce((a, b) => a + b, 0) / past.length : null;
    let verdict = "unknown";
    if (value !== null && prevAvg !== null) {
      const diff = value - prevAvg;
      verdict = Math.abs(diff) <= SAME_EPS * Math.max(Math.abs(prevAvg), 1e-9) ? "same"
        : (dir === "higher" ? diff > 0 : diff < 0) ? "better" : "worse";
    }
    metrics[key] = { value, prevAvg, verdict };
  }
  return { goalId: record.goalId ?? null, at: record.at ?? null, target: FREE_TOKENS_TARGET, metrics, note: ACCOUNT_NOTE };
}
