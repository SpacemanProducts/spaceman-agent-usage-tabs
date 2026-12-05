// What Constance's panel shows at a glance: one card per job, a plain-English "Now" line, and the
// history of past goals. Pure functions over jobs.json / log.jsonl / history.jsonl; the panel only
// formats elapsed time live.
import { jobItems, checklist } from "./constance-checklist.mjs";
import { jobTokens, fmtTokens } from "./constance-tokens.mjs";
import { stageProgress, revMeter } from "./constance-meters.mjs";
import { crashLine, shouldRestart, readCrashes } from "./constance-drivercrash.mjs";
import { freeWarnings } from "./constance-freewarn.mjs";
import { pauseLine, rateLimitLines, RATE_LIMIT } from "./constance-pauses.mjs";
import { failStreakLines } from "./constance-failstreak.mjs";
import { reasonFor } from "./constance-reasons.mjs";

const isPractice = (j) => String(j.summary || "").startsWith("(practice run");

// The owner's words for a job's state.
export function jobStatus(j) {
  if (isPractice(j)) return "practice";
  // A refused job (the agent hit a wall, bin/constance-refusal.mjs) says why on
  // its label; with no recorded reason it is just "refused".
  if (j.status === "refused") {
    // A rate limit is said once per agent on the Now line (rateLimitLines), not on every card.
    if (j.refusal && j.refusal.kind === RATE_LIMIT) return "refused";
    const why = j.refusal && typeof j.refusal === "object" ? String(j.refusal.reason || "").trim() : "";
    return why ? `refused: ${clip(why, 80)}` : "refused";
  }
  return ({ waiting: "queued", held: "held", running: "running", finished: "in review", accepted: "merged",
    "sent back": "sent back", conflict: "conflict", stopped: "stopped" })[j.status] || String(j.status || "queued");
}

const firstLine = (t) => String(t || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);

// Where delegate() routed a job ({agent, model, pool}), for the card's "why" line.
// Only plain objects count; each field is a string clipped to 60 chars or "".
const routeOf = (r) => {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const f = (v) => (typeof v === "string" && v ? clip(v.trim(), 60) : "");
  return { agent: f(r.agent), model: f(r.model), pool: f(r.pool) };
};

// A short title: her --title, else the task's first sentence.
export function jobTitle(j) {
  if (j.title) return clip(String(j.title).trim(), 60);
  const s = firstLine(j.task).split(/(?<=[.!?:])\s|\s\(/)[0].replace(/[.:]$/, "");
  return clip(s, 60);
}

// One-line result: her review note, else the agent's own summary, else nothing.
export function jobResult(j) {
  if (j.status === "conflict") return clip("Merge conflict: left for you, nothing forced", 120);
  if (isPractice(j)) return "Practice: prompt logged, nothing launched";
  if (j.status === "held") return clip(j.heldReason ? `Held: ${j.heldReason}` : "Held until the machine has room", 120);
  return clip(firstLine(j.reviewNote) || firstLine(j.summary), 120);
}

// Cards for the job board, newest goal's jobs first by id, then ready-queue tasks as "queued".
export function cards({ jobs = [], goal = null, queue = [], live = {}, names = (id) => id } = {}) {
  const count = goal ? (Array.isArray(goal.items) && goal.items.length ? goal.items.length : checklist(goal, []).total) : 0;
  const mine = jobs.filter((j) => !goal || !j.goal || j.goal === goal.id).sort((a, b) => a.id - b.id);
  const out = mine.map((j) => {
    const tokens = jobTokens(j, live);
    const end = j.status === "running" ? null : (j.finishedAt || j.stoppedAt || null);
    return {
      id: j.id, key: `job-${j.id}`, worker: j.worker || names(j.agent), agent: j.agent, status: jobStatus(j),
      title: jobTitle(j), files: j.files || [], tokens, tokensText: tokens === null ? "" : fmtTokens(tokens) + " tokens",
      startedAt: j.startedAt || null, endedAt: end, createdAt: j.createdAt || null,
      result: jobResult(j), items: count ? jobItems(j, count) : [],
      // "Give it to Opus": offered on every running card Opus doesn't already have; a stuck
      // one turns orange and offers it prominently. handedFrom names the worker it replaced.
      stuck: j.status === "running" && j.stuck ? String(j.stuck.reason || "stuck") : "",
      canTakeOver: j.status === "running" && !j.handedFrom && j.agent !== "claude",
      handedFrom: j.handedFrom ? String(j.handedFrom.worker || names(j.handedFrom.agent)) : "",
      sandboxLevel: j.sandboxLevel || "strict", host: j.sandboxLevel === "host", levelWhy: j.levelWhy || "",
      routeWhy: String(j.routeWhy || "").trim().slice(0, 200),
      route: routeOf(j.route),
    };
  });
  for (const q of queue) out.push({ id: null, key: `queue-${q.id}`, worker: q.agent ? names(q.agent) : "next free agent", agent: q.agent || "", status: "queued",
    title: clip(firstLine(q.task), 60), files: q.files || [], tokens: null, tokensText: "", startedAt: null, endedAt: null, createdAt: q.at || null, result: "", items: [], routeWhy: "", route: null });
  return out;
}

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);

// The driver's crash sentence for the board's Now line (constance-drivercrash.mjs
// crashLine), or "" when there is nothing calm to say: no crashes at all, or the
// newest is over an hour old. While the restart budget is spent the "stays
// stopped" sentence always shows — the cap only counts the last 10 minutes, so
// it is recent by definition.
const CRASH_VISIBLE_MS = 3600e3;
export function crashNote(stateDir, { now = Date.now() } = {}) {
  if (!shouldRestart(stateDir, { now })) return crashLine(stateDir, { now });
  return readCrashes(stateDir, CRASH_VISIBLE_MS, now).length ? crashLine(stateDir, { now }) : "";
}

// The Now line with the crash sentence prepended as one calm line; "" leaves it
// unchanged. No error card — a missing or stale crash log is simply silence.
export function nowWithCrash(text, stateDir, opts) {
  const c = crashNote(stateDir, opts);
  return c ? `${c} ${text}` : text;
}

// Free-tier windows ending soon (bin/constance-freewarn.mjs): the warnings'
// texts joined with ' ', or "" when none are ending or anything goes wrong —
// a missing catalog included, so this never throws.
export function freeWarnNote(catalog, { now = Date.now(), preferOrder = ["devin", "kilo"] } = {}) {
  try {
    return freeWarnings(catalog, now, preferOrder).map((w) => w.text).join(" ");
  } catch { return ""; }
}

// The Now line's agent-pause sentence (bin/constance-pauses.mjs pauseLine), or
// "" when nothing is paused — and "" on any failure too: a missing state dir or
// a broken pauses file is silence, never an error.
// Rate-limited agents come first, one calm line each (rateLimitLines).
export function pauseNote(dir, now = Date.now(), names = (id) => id) {
  try {
    const line = pauseLine(dir, now);
    let rate = [], streak = [];
    try { rate = rateLimitLines(dir, names, now); } catch {}
    // Fail-streak pauses: one plain line per agent (bin/constance-failstreak.mjs).
    try { streak = failStreakLines(dir, names, now); } catch {}
    // There is no lift-a-pause control: agent-pauses.json entries only expire,
    // so the honest next step is that it ends by itself at the stated time.
    return [...rate, ...streak, line ? `${line} It ends by itself then.` : ""].filter(Boolean).join(" ");
  } catch { return ""; }
}

// Every queued goal still needs the owner's approval (added from the phone), so
// takeNext() (constance-goalqueue.mjs) hands none of them out by itself.
const waitsForApproval = (q) => Array.isArray(q) && q.length > 0 && q.every((g) => g && g.needsApproval === true);

// "Devin 2 is fixing the guard; 2 jobs waiting for review."
// With no goal running, the first line says why the next queued goal didn't start
// by itself, in this order: the last goal needs the owner, the owner paused the
// queue, the goal was stopped, the queue paused for a reason, every queued goal
// waits for approval. None of those: "Free."
export function nowLine({ goal = null, jobs = [], names = (id) => id, goalQueue = [], queuePaused = "", queueHeld = false } = {}) {
  const next = goalQueue.length ? ` ${plural(goalQueue.length, "goal")} queued${queueHeld ? " (queue paused)" : ""}.` : "";
  if (!goal || !["running", "paused"].includes(goal.status)) {
    if (goal && goal.needsOwner) return `She stopped: ${goal.needsOwner}${goalQueue.length ? " The queue waits for you." : ""}`;
    if (queueHeld && goalQueue.length) return `Queue paused: ${plural(goalQueue.length, "goal")} ${goalQueue.length === 1 ? "waits" : "wait"} for Resume queue.`;
    if (goal && goal.status === "stopped" && goalQueue.length) return `The goal was stopped, so the next goal waits for you.`;
    if (queuePaused && goalQueue.length) return `The goal queue is paused: ${queuePaused}`;
    if (waitsForApproval(goalQueue)) return `The next goal waits for your approval on the laptop.`;
    return goal ? `Free. Last goal ${({ done: "finished", stopped: "was stopped", failed: "couldn't finish" })[goal.status] || goal.status}.${next}` : `Free. Give her a goal.${next}`;
  }
  if (goal.status === "paused") return `Paused for her limits: ${goal.pauseReason || "waiting for a reset"}.`;
  const mine = jobs.filter((j) => !j.goal || j.goal === goal.id);
  const running = mine.filter((j) => j.status === "running").sort((a, b) => a.id - b.id);
  const review = mine.filter((j) => j.status === "finished" && !isPractice(j)).length;
  const waiting = mine.filter((j) => j.status === "held" || j.status === "waiting").length;
  const parts = [];
  if (running.length) {
    const who = running.slice(0, 2).map((j) => `${j.worker || names(j.agent)} is on ${j.title ? lower(String(j.title)) : `job ${j.id} (${lower(jobTitle(j))})`}`);
    if (running.length > 2) who.push(`${running.length - 2} more running`);
    parts.push(who.join(", "));
  } else parts.push(review ? "Constance is reviewing" : "Constance is planning");
  if (review) parts.push(`${plural(review, "job")} waiting for review`);
  if (waiting) parts.push(`${plural(waiting, "job")} waiting to start`);
  return parts.join("; ") + "." + next;
}

// The Now line's one next step for a pause state, or "" when there is nothing
// to say (a running goal, a free one, a finished one). nowLine() keeps the
// plain reason; this is the "what now" that goes with it — the same inputs and
// the same branch order, so the two never disagree about which line is showing.
// The steps name only controls the panel really has: "Resume queue" and
// "Start next" (PanelConstanceBoard.qml queue chips; Start next's `goals next`
// clears a stop-for-the-owner via takeNext's force). A goal paused for her
// limits retries by itself — constance-reasons "paused" says so.
export function nowStep({ goal = null, goalQueue = [], queuePaused = "", queueHeld = false } = {}) {
  const queued = goalQueue.length > 0;
  if (!goal || !["running", "paused"].includes(goal.status)) {
    if (goal && goal.needsOwner) return queued ? "Answer it, then press Start next." : "Answer it, then give her a new goal.";
    if (queueHeld && queued) return "Press Resume queue when you're ready.";
    if (goal && goal.status === "stopped" && queued) return "Press Start next to move on.";
    if (queuePaused && queued) return "Press Start next to move on.";
    if (waitsForApproval(goalQueue)) return "Press Approve on it in the queue.";
    return "";
  }
  if (goal.status === "paused") {
    const r = reasonFor("paused");
    return r && r.next ? r.next.charAt(0).toUpperCase() + r.next.slice(1) + "." : "It retries by itself.";
  }
  return "";
}

// ---------------------------------------------------------------- meters

// Stuck false alarms for the current goal: 'stuck' log.jsonl entries for the
// goal's jobs that no later 'takeover' entry for the same job resolved — the
// rule bin/constance-prodreport.mjs uses for its report (a flag that never
// became a takeover was a false alarm). Each job counts once. `log` may be the
// parsed entries or raw JSONL text; missing or malformed input counts as 0
// and never throws.
export function stuckFalseAlarms({ goal = null, jobs = [], log = [] } = {}) {
  try {
    if (!goal) return 0;
    const ids = new Set((Array.isArray(jobs) ? jobs : [])
      .filter((j) => j && (!j.goal || j.goal === goal.id)).map((j) => j.id));
    if (!ids.size) return 0;
    const entries = typeof log === "string"
      ? log.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
      : (Array.isArray(log) ? log : []);
    const lastTakeover = new Map();
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e && typeof e === "object" && e.kind === "takeover" && ids.has(e.job)) lastTakeover.set(e.job, i);
    }
    const alarms = new Set();
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e && typeof e === "object" && e.kind === "stuck" && ids.has(e.job) && (lastTakeover.get(e.job) ?? -1) <= i) alarms.add(e.job);
    }
    return alarms.size;
  } catch { return 0; }
}

// The board's moving parts (bin/constance-meters.mjs): `stage`, the goal's
// progress bar, and `rev`, the Rev Meter, plus `stuckFalseAlarms` for the
// current goal. Spread into the board so the panel reads board.stage,
// board.rev and board.stuckFalseAlarms.
//   items        the checklist's items (checklist(...).items or the whole result), or [] — they only
//                count once a job for the goal exists, or an all-todo list would
//                fake a "checklist" stage while she is still preparing
//   steps        the goal's logged step count (memoryOf(goal).steps.length)
//   prepHistory  how long preparing took on earlier goals (start to first job), ms
//   log          the goal's log.jsonl entries (or raw JSONL), for stuckFalseAlarms
//   running      workers running; lanes  lead lanes running; slots  copy slots open + running
//   perPct       free-agent tokens per 1% of her session (the leverage view), or null
//   workerTokens / leadTokens  this goal's measured token split, or null
export function meters({ goal = null, items = [], jobs = [], steps = 0, prepHistory = [], log = [], now = Date.now(),
  running = 0, lanes = 0, slots = 0, perPct = null, workerTokens = null, leadTokens = null } = {}) {
  const handedOut = !!goal && jobs.some((j) => !j.goal || j.goal === goal.id);
  const list = Array.isArray(items) ? items : (items && Array.isArray(items.items) ? items.items : []);
  // Goal-less jobs count as this goal's everywhere else on the board; tag them so
  // stageProgress's strict goal filter agrees.
  const mine = goal ? jobs.map((j) => (j.goal ? j : { ...j, goal: goal.id })) : jobs;
  return {
    stage: stageProgress({ goal, items: handedOut ? list : [], jobs: mine, steps, prepHistory, now }),
    rev: revMeter({ running, lanes, slots, perPct, workerTokens, leadTokens }),
    stuckFalseAlarms: stuckFalseAlarms({ goal, jobs, log }),
  };
}

// ---------------------------------------------------------------- history

const OUTCOME = { done: "done", failed: "couldn't finish", stopped: "stopped" };

// The record kept for a finished goal (history.jsonl).
export function goalRecord(goal, jobs = [], live = {}) {
  const mine = jobs.filter((j) => j.goal === goal.id);
  let tokens = 0, cantTell = 0;
  for (const j of mine.filter((j) => j.startedAt && !isPractice(j))) { const n = jobTokens(j, live); if (n === null) cantTell++; else tokens += n; }
  const list = checklist(goal, jobs);
  return {
    id: goal.id, text: goal.text, dir: goal.dir, startedAt: goal.startedAt, finishedAt: goal.finishedAt || Date.now(),
    status: goal.status, outcome: goal.needsOwner ? "needs you" : (OUTCOME[goal.status] || goal.status), needsOwner: goal.needsOwner || "",
    jobs: mine.length, merged: mine.filter((j) => j.status === "accepted" && !isPractice(j)).length,
    sentBack: mine.filter((j) => j.status === "sent back").length, practice: mine.length > 0 && mine.every(isPractice),
    tokens: tokens || cantTell === 0 ? tokens : null, tokensCantTell: cantTell, itemsDone: list.done, itemsTotal: list.total,
    leverage: goal.leverage || null,
  };
}

// Goals older than history.jsonl, rebuilt from the log: each "goal" entry up to its report/stop/failure.
// Jobs and merges are counted from handoff and review lines; tokens weren't kept then, so they're unknown.
export function goalsFromLog(log = []) {
  const out = [];
  let cur = null;
  const close = (e, status) => { if (!cur) return; cur.finishedAt = e.at; cur.status = status; cur.outcome = OUTCOME[status]; out.push(cur); cur = null; };
  for (const e of log) {
    if (e.kind === "goal") {
      if (cur) { cur.outcome = "unknown"; cur.status = "unknown"; cur.finishedAt = null; out.push(cur); }
      const m = String(e.text || "").match(/^([\s\S]*) \(in (.*)\)$/);
      cur = { id: `log-${e.at}`, text: m ? m[1] : String(e.text || ""), dir: m ? m[2] : "", startedAt: e.at, finishedAt: null, status: "", outcome: "",
        jobs: 0, merged: 0, sentBack: 0, tokens: null, tokensCantTell: 0, fromLog: true, practice: false, seen: new Set(), practiceSeen: new Set() };
    } else if (!cur) continue;
    else if (e.kind === "handoff" || e.kind === "held") cur.seen.add(e.job);
    else if (e.kind === "practice") { cur.seen.add(e.job); cur.practiceSeen.add(e.job); }
    else if (e.kind === "review") { if (e.verdict === "accept") cur.merged++; else cur.sentBack++; }
    else if (e.kind === "report") close(e, "done");
    else if (e.kind === "stopped") close(e, "stopped");
    else if (e.kind === "failed") close(e, "failed");
  }
  for (const g of out) {
    g.jobs = g.seen.size; g.practice = g.jobs > 0 && g.practiceSeen.size === g.jobs; if (g.practice) g.merged = 0;
    delete g.seen; delete g.practiceSeen;
  }
  return out;
}

// One short line for a history row: "2/3 items · 4 jobs · 1h 0m", with her leverage
// label tacked on when the meter had enough spent to measure (perPct not null).
// Log-rebuilt goals have no item counts, so that part is simply left out.
const rowSummary = (r) => {
  const bits = [];
  if (Number.isFinite(r.itemsTotal)) bits.push(`${r.itemsDone || 0}/${r.itemsTotal} items`);
  bits.push(plural(r.jobs || 0, "job"));
  const t = took(r.took);
  if (t) bits.push(t);
  if (r.leverage && r.leverage.perPct != null) bits.push(r.leverage.label);
  return bits.join(" · ");
};

// Newest first: kept records, plus log-rebuilt goals that no record covers (same start within a minute),
// plus the current goal once it has ended and isn't recorded yet.
export function history({ records = [], log = [], goal = null, jobs = [], live = {}, limit = 30 } = {}) {
  const all = [...records];
  const covered = (at) => all.some((r) => Math.abs(Number(r.startedAt) - Number(at)) < 60e3);
  if (goal && !["running", "paused"].includes(goal.status) && !all.some((r) => r.id === goal.id)) all.push(goalRecord(goal, jobs, live));
  for (const g of goalsFromLog(log)) if (!covered(g.startedAt)) all.push(g);
  return all.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit).map((r) => {
    const row = { ...r, took: r.finishedAt && r.startedAt ? r.finishedAt - r.startedAt : null, leverage: r.leverage || null };
    row.tokensText = r.tokens === null || r.tokens === undefined ? "" : fmtTokens(r.tokens) + (r.tokensCantTell ? "+" : "");
    row.summary = rowSummary(row);
    return row;
  });
}

// "2h 5m" / "12m" / "40s".
export function took(ms) {
  if (typeof ms !== "number" || !(ms >= 0)) return "";
  const s = Math.round(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return `${d}d ${h % 24}h`;
  if (h) return `${h}h ${m % 60}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}
