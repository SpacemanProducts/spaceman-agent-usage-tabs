// Constance productivity report: the "Copy productivity report" button's text —
// one plain-text page the owner can paste to Claude after a goal. report()
// takes the goal's numbers already gathered (record), the last goals' records
// (compare), the top fixes and any follow-ups, and prints them in a fixed
// layout. Every missing number prints "not available"; nothing is guessed.
// The layout is fixed, so the result never exceeds MAX_LINES lines however
// long the inputs (long strings are clipped, lists capped).
//
// Inputs (all optional except `record`):
//   record   { goal: "id" | { id, text|title }, outcome?, status?,
//              startedAt?, finishedAt? (ms) or tookMs?,
//              jobs?, sentBack?, tokens?, perPct?, spentPct?,
//              copies?: { slots?, filledPct?, avgRunning?, idleMinutes?,
//                         idleByCause? } — the same fields also work flat on
//              record (or under record.devin / record.slots),
//              stuckFalseAlarms?, stuckFlags? }
//              history.jsonl goal records work as-is (perPct is read from
//              their leverage object).
//   compare  records like `record`, most recent first; only the first
//            COMPARE_GOALS are used.
//   fixes    strings or { text } — only the first TOP_FIXES are printed.
//   followUp a string or a list of strings/{ text } — owner follow-ups.
//
// CLI: node bin/constance-prodreport.mjs <stateDir> [goalId] builds the record
// from jobs.json, log.jsonl, history.jsonl, ratio-samples.jsonl and
// leverage.jsonl in the state dir and prints the report. goalId picks a
// history record (or the live goal in jobs.json); default is the newest
// finished goal.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fmtTokens } from "./constance-tokens.mjs";
import { took } from "./constance-board.mjs";
import { sessionSpent, readSamples, leverage, TARGET_PER_PCT } from "./constance-leverage.mjs";
import { ratioReport } from "./constance-ratio-report.mjs";
import { PUBLISHED_MAX } from "./constance-ramp.mjs";

export const MAX_LINES = 59;
export const COMPARE_GOALS = 5;
export const TOP_FIXES = 3;
export const MAX_FOLLOW_UPS = 6;
export const MAX_IDLE_CAUSES = 4;
// The agreed baseline the copies block is read against. TARGET_PER_PCT —
// the tokens-per-1% target — is constance-leverage's, re-exported for callers.
export const BASELINE = { filledPct: 24, avgRunning: 2.4, slots: 10, perPct: 1.5e6 };
export { TARGET_PER_PCT };

const NA = "not available";
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
// One safe line fragment: no newlines, clipped, never empty-looking lies.
const txt = (v, n = 120) => {
  const s = String(v ?? "").replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
};
const fmt1 = (n) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());
const pct1 = (n) => `${fmt1(Math.round(n * 10) / 10)}%`;
// Minutes (fractional ok) as "42m" / "1h 5m".
const mins = (m) => {
  if (!Number.isFinite(m)) return NA;
  const r = Math.round(m * 10) / 10;
  return r < 60 ? `${fmt1(r)}m` : `${Math.floor(r / 60)}h ${Math.round(r % 60)}m`;
};

// id/title/outcome plus the shared numbers, normalized from either a
// prodreport record or a history.jsonl goal record.
function view(g) {
  const r = g && typeof g === "object" ? g : {};
  const go = r.goal && typeof r.goal === "object" ? r.goal : null;
  const id = go ? (go.id ?? r.id) : (r.goal ?? r.id);
  const title = go ? (go.text || go.title || "") : (r.text || r.title || "");
  const t = txt(title, 80);
  const ms = num(r.tookMs) ?? (num(r.finishedAt) && num(r.startedAt) ? r.finishedAt - r.startedAt : null);
  const hours = ms !== null && ms > 0 ? ms / 3600e3 : null;
  const jobs = num(r.jobs), sentBack = num(r.sentBack), tokens = num(r.tokens);
  const perPct = num(r.perPct) ?? num(r.leverage && r.leverage.perPct);
  const jph = jobs !== null && hours !== null ? jobs / hours : null;
  return {
    id, label: `${id ?? "?"}${t ? ` "${t}"` : ""}`,
    outcome: txt(r.outcome || r.status || "", 40), ms, hours, jobs, sentBack, tokens, perPct, jph,
    spentPct: num(r.spentPct) ?? num(r.leverage && r.leverage.spentPct),
  };
}

// The copies block: nested under copies/devin/slots or flat on the record.
function copiesOf(r) {
  const c = [r.copies, r.devin, r.slots].find((x) => x && typeof x === "object") || {};
  const pick = (k) => num(c[k]) ?? num(r[k]);
  const slots = pick("slots"), avgRunning = pick("avgRunning");
  let filledPct = pick("filledPct");
  if (filledPct === null && avgRunning !== null && slots) filledPct = (avgRunning / slots) * 100;
  return {
    slots, filledPct, avgRunning,
    idleMinutes: pick("idleMinutes"),
    idleByCause: c.idleByCause ?? r.idleByCause ?? null,
  };
}

// idleByCause as { cause: minutes } | [{ cause, minutes }] | ["cause", ...] ->
// sorted "cause Nmin" fragments, biggest first, capped at MAX_IDLE_CAUSES.
function causeLines(v) {
  let rows = [];
  if (Array.isArray(v)) {
    rows = v.map((x) => (typeof x === "string" ? { cause: x, minutes: null }
      : { cause: x && x.cause, minutes: num(x && x.minutes) }));
  } else if (v && typeof v === "object") {
    rows = Object.entries(v).map(([cause, minutes]) => ({ cause, minutes: num(minutes) }));
  }
  rows = rows.filter((x) => txt(x.cause, 40)).sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1));
  const head = rows.slice(0, MAX_IDLE_CAUSES)
    .map((x) => `${txt(x.cause, 40)} ${x.minutes === null ? "" : mins(x.minutes)}`.trim());
  if (rows.length > MAX_IDLE_CAUSES) head.push(`+${rows.length - MAX_IDLE_CAUSES} more`);
  return head;
}

const listOf = (v) => {
  const arr = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
  return arr.map((x) => (typeof x === "string" ? x : x && (x.text ?? x.fix ?? x.note))).filter((x) => txt(x, 160)).map((x) => txt(x, 160));
};

// The report text. See the header for the input shapes.
export function report(record, compare = [], fixes = [], followUp = []) {
  const v = view(record);
  const L = ["Constance productivity report", `Goal ${v.label}`];
  const tail = [v.outcome, v.ms !== null ? `took ${took(v.ms)}` : ""].filter(Boolean).join(" · ");
  if (tail) L[1] += ` — ${tail}`;
  L.push("");

  // Copy slots beside the agreed baseline.
  const c = copiesOf(record && typeof record === "object" ? record : {});
  L.push(`Copy slots — baseline ${BASELINE.filledPct}% filled · ${BASELINE.avgRunning} of ${BASELINE.slots} running · ${fmtTokens(BASELINE.perPct)} tokens per 1%:`);
  const filled = c.filledPct === null ? NA : pct1(c.filledPct);
  const running = c.avgRunning === null ? NA : `${fmt1(c.avgRunning)} of ${c.slots ?? "?"} running`;
  const idle = c.idleMinutes === null || c.idleMinutes === undefined ? NA : `${fmt1(c.idleMinutes)} slot-min`;
  L.push(`  filled: ${filled} · avg running: ${running} · idle: ${idle}`);
  const causes = causeLines(c.idleByCause);
  L.push(`  idle by cause: ${causes.length ? causes.join(" · ") : NA}`);
  L.push("");

  // Output and cost.
  L.push("Work:");
  L.push(`  jobs: ${v.jobs === null ? NA : v.jobs} · rate: ${v.jph === null ? NA : `${fmt1(v.jph)}/h`} · took: ${v.ms === null ? NA : took(v.ms)}`);
  const sbPct = v.jobs && v.sentBack !== null ? ` (${Math.round((v.sentBack / v.jobs) * 100)}%)` : "";
  L.push(`  sent back: ${v.sentBack === null ? NA : v.sentBack}${sbPct}`);
  L.push(`  tokens: ${v.tokens === null ? NA : fmtTokens(v.tokens)}`);
  L.push(`  tokens per 1% of session: ${v.perPct === null ? NA : fmtTokens(v.perPct)} (target ${fmtTokens(TARGET_PER_PCT)})`);
  if (v.spentPct !== null) L.push(`  session window spent: ${pct1(v.spentPct)}`);
  L.push(`  note: the Session % counts all Claude use on the account, not only Constance's, so real leverage is likely higher.`);
  const fa = num(record && record.stuckFalseAlarms), fl = num(record && record.stuckFlags);
  L.push(`  stuck false alarms: ${fa === null ? NA : fa}${fl !== null ? ` of ${fl} flags` : ""}`);
  L.push("");

  // The last few goals, one line each, then their average.
  const cmp = (Array.isArray(compare) ? compare : []).slice(0, COMPARE_GOALS).map(view);
  if (!cmp.length) L.push("vs the last 5 goals: none recorded.");
  else {
    L.push("vs the last 5 goals (newest first):");
    for (const g of cmp) {
      L.push(`- ${g.label}: ${g.jobs === null ? NA : `${g.jobs} jobs`} · sent back ${g.sentBack === null ? NA : g.sentBack} · ${g.tokens === null ? NA : fmtTokens(g.tokens)} · ${g.perPct === null ? NA : `${fmtTokens(g.perPct)}/1%`} · ${g.jph === null ? NA : `${fmt1(g.jph)}/h`}`);
    }
    const avg = (k, f) => {
      const xs = cmp.map((g) => g[k]).filter((x) => x !== null);
      return xs.length ? f(xs.reduce((a, b) => a + b, 0) / xs.length) : NA;
    };
    L.push(`  avg: ${avg("jobs", fmt1)} jobs · sent back ${avg("sentBack", fmt1)} · ${avg("tokens", (n) => fmtTokens(Math.round(n)))} · ${avg("perPct", (n) => fmtTokens(Math.round(n)))}/1% · ${avg("jph", fmt1)}/h`);
  }
  L.push("");

  const fx = listOf(fixes).slice(0, TOP_FIXES);
  if (!fx.length) L.push("Top fixes: none.");
  else { L.push("Top fixes:"); fx.forEach((f, i) => L.push(`  ${i + 1}. ${f}`)); }
  L.push("");

  const fu = listOf(followUp).slice(0, MAX_FOLLOW_UPS);
  if (!fu.length) L.push("Follow-ups: none.");
  else { L.push("Follow-ups:"); for (const f of fu) L.push(`  - ${f}`); }

  while (L.length && L[L.length - 1] === "") L.pop();
  return L.slice(0, MAX_LINES).join("\n");
}

// ---------------------------------------------------------------- state dir

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const readJsonl = (file) => {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && typeof x === "object");
  } catch { return []; }
};

// log.jsonl 'route' step names -> the ratio report's step names.
const ROUTE_STEP = { plan: "planning", spec: "specs", review: "reviews", "review-failed": "reviews", fix: "fixes", conflict: "fixes" };

// Build the report for one goal from a Constance state dir. goalId picks a
// history.jsonl record (or the live goal in jobs.json); default is the newest
// finished goal, else the live one. Returns the report text.
export function reportFor(dir, goalId = null) {
  const hist = readJsonl(path.join(dir, "history.jsonl")).filter((r) => !r.kind)
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const state = readJson(path.join(dir, "jobs.json")) || {};
  const cur = state.goal && typeof state.goal === "object" ? state.goal : null;
  const live = cur && !["running", "paused"].includes(cur.status);

  let target = null, histRec = null;
  if (goalId !== null && goalId !== undefined && goalId !== "") {
    const i = hist.findIndex((r) => String(r.id) === String(goalId));
    if (i >= 0) { target = hist[i]; histRec = target; }
    else if (cur && String(cur.id) === String(goalId)) target = cur;
    else throw new Error(`no goal ${goalId} in ${dir}`);
  } else {
    target = live ? cur : hist[0] || cur;
    if (target && hist.some((r) => r.id === target.id)) histRec = hist.find((r) => r.id === target.id);
  }
  if (!target) throw new Error(`no goal record in ${dir}`);

  const startedAt = num(target.startedAt) || 0;
  const finishedAt = num(target.finishedAt) || null;
  const allJobs = Array.isArray(state.jobs) ? state.jobs : [];
  const jobs = allJobs.filter((j) => j && (j.goal === target.id || (!j.goal && !target.id))).map((j) => ({
    ...j, verdict: j.status === "accepted" || j.status === "merged" ? "accept" : j.status === "sent back" ? "send-back" : "review",
  }));
  const routes = readJsonl(path.join(dir, "log.jsonl"))
    .filter((l) => l.kind === "route" && l.model && Number(l.at) >= startedAt && (finishedAt === null || Number(l.at) <= finishedAt))
    .map((l) => ({ step: ROUTE_STEP[l.step] || l.step, model: l.model }));
  const samples = readSamples(path.join(dir, "ratio-samples.jsonl"), startedAt || undefined);
  const slots = Object.values(PUBLISHED_MAX).reduce((n, x) => n + (Number(x) || 0), 0) || 10;
  const rr = ratioReport({ goal: { id: target.id }, jobs, routes, samples, slots, sessionStartPct: null, sessionEndPct: null });

  // Tokens per 1% of her session: worker tokens over the Session points spent
  // since the goal started (leverage.jsonl samples).
  const spent = sessionSpent(readSamples(path.join(dir, "leverage.jsonl"), startedAt || undefined));
  const tokens = num(histRec && histRec.tokens) ?? num(target.tokens) ?? rr.devinTokens;
  const lev = leverage({ tokens, spentPct: spent });

  // Stuck flags vs Opus takeovers inside the goal's window: a flag that never
  // turned into a takeover was a false alarm.
  let stuckFlags, stuckFalseAlarms;
  if (startedAt) {
    const until = finishedAt || Date.now();
    const log = readJsonl(path.join(dir, "log.jsonl"));
    const stuckJobs = new Set(log.filter((l) => l.kind === "stuck" && Number(l.at) >= startedAt && Number(l.at) <= until).map((l) => l.job));
    const taken = new Set(log.filter((l) => l.kind === "takeover" && Number(l.at) >= startedAt && Number(l.at) <= until).map((l) => l.job));
    stuckFlags = stuckJobs.size;
    stuckFalseAlarms = Math.max(0, stuckJobs.size - taken.size);
  }

  const record = {
    goal: { id: target.id, text: target.text || target.title || "" },
    outcome: target.outcome || target.status || "", status: target.status || "",
    startedAt, finishedAt, tookMs: finishedAt !== null ? finishedAt - startedAt : null,
    jobs: num(histRec && histRec.jobs) ?? num(target.jobs) ?? (jobs.length || null),
    sentBack: num(histRec && histRec.sentBack) ?? num(target.sentBack) ?? (jobs.length ? rr.sentBack : null),
    tokens, perPct: lev.perPct, spentPct: spent > 0 ? spent : null,
    copies: {
      slots, avgRunning: samples.length ? rr.copiesAvg : null,
      idleMinutes: samples.length ? rr.idleSlotMinutes : null,
      idleByCause: null,   // causes aren't sampled yet; the wiring can pass them
    },
    stuckFlags, stuckFalseAlarms,
  };

  const compare = hist.filter((r) => !target.id || String(r.id) !== String(target.id)).slice(0, COMPARE_GOALS);
  const followUp = [...new Set([histRec && histRec.needsOwner, histRec && histRec.failReason,
    ...(Array.isArray(histRec && histRec.endNotes) ? histRec.endNotes : []),
    target.needsOwner, target.failReason].filter(Boolean))];
  return report(record, compare, rr.topFixes, followUp);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = process.argv[2], goalId = process.argv[3];
  if (!dir) {
    console.error("usage: node bin/constance-prodreport.mjs <stateDir> [goalId]");
    process.exit(2);
  }
  try {
    console.log(reportFor(dir, goalId));
  } catch (e) {
    console.error(`constance-prodreport: ${e.message}`);
    process.exit(1);
  }
}
