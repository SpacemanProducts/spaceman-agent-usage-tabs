// constance-statusview.mjs — the status and board view code split out of
// constance.mjs: token keeping, the board payload, the leverage/ratio samplers,
// the milk status and statusPayload()/status() themselves. Shared state comes
// from constance-ctx.mjs — never constance.mjs (that would be an import cycle).
// statusPayload()'s sweep() and copiesView() stayed in constance.mjs (sweep()
// already fills slots); they are bound once by bindStatusDeps() before any
// command runs.
import fs from "node:fs";
import path from "node:path";
import { store, ENV, readData, readSettings, practiceMode, limitOf, copySlots, asAccepted, readHistory, sparePlan, judged, brainNow, brainTop, brainOf, agentOf, paceNow, leadInfo, writeAtomic, out } from "./constance-ctx.mjs";
import { tokenMeter, matchJobs, snapshots, readRecords, usageFile, refreshInBackground, refreshNow } from "./constance-tokens.mjs";
import { checklist } from "./constance-checklist.mjs";
import { noWorkersLine } from "./constance-noworkers.mjs";
import { cards, nowLine, nowStep, nowWithCrash, freeWarnNote, pauseNote, history, meters } from "./constance-board.mjs";
import { leadTokens as leadTokenTotal } from "./constance-meters.mjs";
import { readGoalQueue } from "./constance-goalqueue.mjs";
import { queueView, readyTasks } from "./constance-queue.mjs";
import { read as overviewRead } from "./constance-overview.mjs";
import { today as devinMetricToday, sample as devinMetricSample, addSample as devinMetricAdd } from "./constance-devinmetric.mjs";
import { stateDir as jobsStateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";
import { sample as slotSample, append as slotAppend } from "./constance-slotsampler.mjs";
import { memoryOf } from "./constance-handoff.mjs";
import { readWeekState, writeWeekState, weekStatus } from "./constance-weekwire.mjs";
import { scoreRows, readScorecard, sizeHint, scoreLine } from "./constance-scorecard.mjs";
import { scoreboard, RANGES, RANGE_LABELS } from "./constance-scoreboard.mjs";
import { readGoalOutcomes } from "./constance-outcomes.mjs";
import { useItOrLoseItOn } from "./constance-spare.mjs";
import { addSample, readSamples, sessionSpent, leverage, TARGET_PER_PCT } from "./constance-leverage.mjs";
import { readMilk, milkPolicy, milkStep, MILK_STEPS } from "./constance-milk.mjs";
import { autoTakeoverOn } from "./constance-takeover.mjs";
import { wallFile } from "./constance-wall.mjs";
import { ratioReport, saveReport } from "./constance-ratio-report.mjs";
import { addLesson } from "./constance-lessons.mjs";
import { recentSignals } from "./constance-notify.mjs";
import { PUBLISHED_MAX } from "./constance-ramp.mjs";
import { progressLine } from "./constance-progress.mjs";
import { modelName } from "./constance-model.mjs";
import { milkLabel } from "./constance-brain.mjs";
import { tiles, isLargePlan } from "./constance-tiles.mjs";
import { loadCatalog, plansFor } from "./model-catalog.mjs";
import { firstRunCard } from "./constance-firstrun.mjs";
import { resolveLevel, describe as describeLevel, validateEntry } from "./constance-levels.mjs";
import { reasonFor } from "./constance-reasons.mjs";

// The pieces of statusPayload() that stayed in constance.mjs (the sweep and
// the copies view; sweep() already fills slots): bound once by constance.mjs
// at startup.
let hooks = {};
export function bindStatusDeps(d) { hooks = d; }

// The progress ping's inputs statusPayload() last computed, for the driver
// heartbeat's throttled notify-send. A live binding: heartbeat reads the
// current value, statusPayload writes it.
export let lastProgressArgs = null;

// Token meter: keep each launched job's last matched count on the job (worktrees are
// dropped after review and their records with them). `fresh` rescans the usage
// records first; otherwise a background rescan is started while a worker runs.
export function keepTokens(fresh = false) {
  if (fresh) refreshNow(ENV);
  const s = store.read();
  if (!fresh && s.jobs.some((j) => j.status === "running")) refreshInBackground({ env: ENV, gap: ENV.CONSTANCE_TOKENS_GAP_MS ? Number(ENV.CONSTANCE_TOKENS_GAP_MS) : undefined });   // tests shorten the 30 s gap
  const { records } = readRecords(usageFile(ENV));
  const keep = snapshots(s.jobs, matchJobs(s.jobs, records));
  if (Object.keys(keep).length) store.update((x) => { for (const j of x.jobs) if (keep[j.id]) j.tokens = keep[j.id]; });
  return records;
}
export function tokensView(s, d, records) {
  const names = Object.fromEntries((d.agents || []).filter((a) => a.name).map((a) => [a.id, a.name]));
  const { live, ...view } = tokenMeter({ jobs: s.jobs, goal: s.goal, records, name: (id) => names[id] || (id ? id[0].toUpperCase() + id.slice(1) : id) });
  return view;
}

// How long preparing took on earlier goals: goal start to its first handed-out
// job (handoff, practice or held), measured from the log's entries. Goals still
// on record only as history.jsonl rows carry no job times, so the log is the
// source; the running goal's own segment is skipped. Empty when nothing is known.
function prepHistory(s, log) {
  const cutoff = s.goal && ["running", "paused"].includes(s.goal.status) ? (s.goal.startedAt || Infinity) : Infinity;
  const out = [];
  let start = null;
  for (const e of log || []) {
    if (e.kind === "goal") { start = Number.isFinite(e.at) && e.at < cutoff ? e.at : null; continue; }
    if (start === null) continue;
    if (["handoff", "practice", "held"].includes(e.kind)) {
      if (Number.isFinite(e.at) && e.at > start) out.push(e.at - start);
      start = null;
    } else if (["report", "stopped", "failed"].includes(e.kind)) start = null;
  }
  return out;
}

// The week's pace wire (constance-weekwire.mjs): where the week stands and the
// drifted intensity her prompt runs on. The drift state persists in her state
// dir, rewritten only when it actually moved (a fresh `at` stamp alone doesn't
// count); the board gets the result minus that state, null with no weekly reading.
export function weekBoard(s, d) {
  const cl = checklist(s.goal, asAccepted(s.jobs));
  const prev = readWeekState(store.dir);
  const w = weekStatus({ limits: brainOf(d).limits, settings: readSettings(), state: prev, now: Date.now(),
    openItems: cl.items.filter((i) => i.state !== "done").length,
    running: s.jobs.filter((j) => ["running", "waiting"].includes(j.status)).length,
    stopped: !!s.goal && ["paused", "stopped"].includes(s.goal.status) });
  if (!w) return null;
  const { state, ...week } = w;
  if (JSON.stringify({ ...prev, at: 0 }) !== JSON.stringify({ ...state, at: 0 })) writeWeekState(store.dir, state);
  return week;
}

// pace.mjs's window titles mapped to the kinds constance-tiles.mjs knows
// (Session is the 5-hour window, Weekly the 7-day one — WINDOWS in
// constance-pace.mjs); any other title keeps no kind and tiles falls back.
const PACE_KIND = { Session: "5h", Weekly: "weekly" };

// Whether the brain agent's plan counts as "large" for the tiles' rate tile.
// data.json's `plan` is a display string, so the answer comes from the catalog
// via the record's planDetect (collect.mjs): a known detection's plan id picks
// its catalog entry; otherwise candidates count only when every id resolves
// and each entry is large (agy reports "ultra" for both Ultra 5x and 20x, and
// both are large anyway); a record whose `plan` is already an object keeps the
// old direct check. A plan name string is never guessed at.
export function leadPlanIsLarge(record, catalog, agentId) {
  const byId = new Map();
  for (const p of plansFor(agentId, catalog)) if (p && typeof p === "object" && p.id != null) byId.set(p.id, p);
  const pd = record?.planDetect && typeof record.planDetect === "object" ? record.planDetect : null;
  if (pd?.known === true) {
    const entry = byId.get(pd.plan);
    if (entry) return isLargePlan(entry);
  }
  const cands = Array.isArray(pd?.candidates) ? pd.candidates : [];
  if (cands.length) {
    const entries = cands.map((id) => byId.get(id));
    if (entries.every(Boolean) && entries.every((e) => isLargePlan(e))) return true;
  }
  const plan = record?.plan;
  return isLargePlan(plan && typeof plan === "object" ? plan : null);
}

function boardView(s, d, records, p, agents) {
  const names = Object.fromEntries((d.agents || []).filter((a) => a.name).map((a) => [a.id, a.name]));
  const name = (id) => names[id] || (id ? id[0].toUpperCase() + id.slice(1) : id);
  const live = matchJobs(s.jobs, records);
  const gq = readGoalQueue(store.dir);
  const cl = checklist(s.goal, asAccepted(s.jobs));
  const log = store.readLog(5000);
  // The Rev Meter's inputs: running workers (lead lanes counted apart), the
  // copy slots free plus the ones busy, her per-1% leverage and the goal's
  // measured worker/lead token split — each null when it can't be known.
  const goalTokens = tokenMeter({ jobs: s.jobs, goal: s.goal, records }).goal;
  const workerTokens = goalTokens && (goalTokens.total > 0 || goalTokens.cantTell === 0) ? goalTokens.total : null;
  const leadTokens = leadTokenTotal(s.goal, records, brainNow().id);
  const busyJobs = s.jobs.filter((j) => ["running", "waiting"].includes(j.status));
  const lanes = busyJobs.filter((j) => j.lane).length;
  const running = busyJobs.length - lanes;
  let freeSlots = 0;
  if (s.goal) for (const agent of Object.keys(PUBLISHED_MAX)) freeSlots += Math.max(0, limitOf(agent) - copySlots(s, agent, s.goal.dir).length);
  const lev = leverageView(s, workerTokens);
  // The four top tiles (constance-tiles.mjs): done/total off the checklist,
  // running out of the copy slots, the brain's binding pace window, and the
  // rate tile — per-1% leverage, or accepted/hour on a large plan. Anything
  // not reported goes in as null (never 0) so the tile says "unknown"/"—".
  // A failure here must never take status down with it.
  let tilesView = null, tilesError = null;
  try {
    const g = s.goal;
    const started = g && Number.isFinite(g.startedAt) ? g.startedAt : null;
    const brainRec = agentOf(d, brainNow().id);
    tilesView = tiles({
      done: g && cl.total ? `${cl.done}/${cl.total}` : null,
      running: g ? running : null,
      maxRunning: g ? freeSlots + running : null,
      leadWindows: (p?.windows || []).map((w) => ({ ...w, kind: w?.kind || PACE_KIND[w?.title] || null })),
      leverageTokensPer1: lev.perPct ?? null,
      largePlan: leadPlanIsLarge(brainRec, loadCatalog(), brainNow().id),
      acceptedJobs: g ? asAccepted(s.jobs).filter((j) => (!j.goal || j.goal === g.id) && j.status === "accepted").length : null,
      hours: started === null ? null : (Date.now() - started) / 3600000,
    });
  } catch (e) { tilesError = { error: String(e?.message || e) }; }
  let firstRun;
  try { firstRun = firstRunCard({ settings: readSettings(), data: d, catalog: loadCatalog() }); }
  catch (e) { firstRun = { needed: false, error: String(e.message || e) }; }
  const nowText = nowWithCrash(nowLine({ goal: s.goal, jobs: s.jobs.map((j) => (j.status === "merged" ? { ...j, status: "finished" } : j)), names: name, goalQueue: gq.goals, queuePaused: gq.paused, queueHeld: gq.ownerPaused }), store.dir);
  const freeWarn = freeWarnNote(loadCatalog(), { preferOrder: ["devin", "kilo"] });
  const pause = pauseNote(store.dir, Date.now(), name);
  // No worker available: one plain line, under the goal box before a goal
  // starts (board.noWorkers) and on the Now line while one runs.
  let noWorkers = "";
  try { noWorkers = noWorkersLine(agents, { brainName: name(brainNow().id) }); } catch {}
  const goalLive = !!s.goal && ["running", "paused"].includes(s.goal.status);
  return {
    ...meters({ goal: s.goal, items: cl.items, jobs: s.jobs, steps: memoryOf(s.goal).steps.length,
      prepHistory: prepHistory(s, log), now: Date.now(), running, lanes, slots: freeSlots + running,
      perPct: lev.perPct, workerTokens, leadTokens, log }),
    tiles: tilesView,
    tilesError,
    checklist: cl,
    week: weekBoard(s, d),
    cards: cards({ jobs: s.jobs, goal: s.goal, queue: s.goal && ["running", "paused"].includes(s.goal.status) ? queueView(s.goal.dir, store.dir, s.goal.id) : [], live, names: name }),
    // A merged job still waits for her review, so the Now line counts it with the finished ones.
    now: [nowText, nowStep({ goal: s.goal, goalQueue: gq.goals, queuePaused: gq.paused, queueHeld: gq.ownerPaused }), freeWarn, pause, goalLive ? noWorkers : ""].filter(Boolean).join(" "),
    noWorkers,
    history: history({ records: readHistory(), log, goal: s.goal, jobs: s.jobs, live }),
    goalQueue: gq,
    scorecard: scorecardView(name, s.goal?.dir, agents),
    scoreboard: scoreboardView(s),
    firstRun,
  };
}

// The panel's SCORECARD: one line per agent with a size hint, and the use-it-or-lose-it state.
// Zero-job rows (seeded agents like Freebuff/Kilo that never ran) leave `rows` and
// show up in `idle` instead, with the judge() reason they sat out when one is known.
function scorecardView(name, dir, agents = []) {
  const judgedById = new Map((Array.isArray(agents) ? agents : []).map((a) => [a && a.id, a]));
  const rows = [], idle = [];
  for (const r of scoreRows(readScorecard(store.dir), name)) {
    if (r.jobs > 0) {
      const h = sizeHint(r);
      rows.push({ agent: r.agent, name: r.name, line: scoreLine(r), hint: `${h.note}: up to ${h.maxFiles} file${h.maxFiles === 1 ? "" : "s"} a job` });
    } else {
      const j = judgedById.get(r.agent);
      idle.push({ agent: r.agent, reason: j?.reason || "no jobs yet", reasonKey: j?.reasonKey ?? null, next: j?.next ?? null });
    }
  }
  // A judged agent that never ran has no scorecard row at all, so the loop
  // above misses it; it still belongs in `idle` with its judge() reason.
  // Agents with jobs already sit in `rows` (or `idle` for zero-job rows) and
  // are skipped.
  const listed = new Set([...rows, ...idle].map((x) => x.agent));
  for (const a of judgedById.values()) {
    if (a && a.id && !listed.has(a.id)) idle.push({ agent: a.id, reason: a.reason || "no jobs yet", reasonKey: a.reasonKey ?? null, next: a.next ?? null });
  }
  const spareOn = useItOrLoseItOn(readSettings());
  let spare = "", sparePlanError = null;
  if (spareOn && dir) {
    try { const p = sparePlan(dir, readData()); spare = p.picks.length ? p.reason : ""; }
    catch (e) { sparePlanError = { error: String(e?.message || e) }; }
  }
  return { rows, idle, spareOn, spare, sparePlanError };
}

// The panel's SCOREBOARD: per-range (goal/today/week) per-agent job outcomes
// from constance-scoreboard.mjs. A bad jobs list must never take status down:
// the failure keeps its message instead of throwing.
function scoreboardView(s) {
  try {
    return { ranges: RANGES.map((r) => ({ range: r, label: RANGE_LABELS[r],
      ...scoreboard(s.jobs, { range: r, goalId: s.goal?.id, now: Date.now() }) })) };
  } catch (e) {
    return { ranges: [], error: e?.message || String(e) };
  }
}

// ---------------------------------------------------------------- leverage, remote
// The leverage meter's samples file: one Claude-session reading at most every
// 60 s, shared by status calls, the remote command and the driver heartbeat.
// The file's own mtime is the throttle, so separate processes agree.
const leverageFile = () => path.join(store.dir, "leverage.jsonl");
export const SAMPLE_GAP_MS = 60e3;

function sampleLeverage(p) {
  const used = (p?.windows || []).find((w) => w.title === "Session")?.used;
  if (!Number.isFinite(used)) return;
  const f = leverageFile();
  try { if (Date.now() - fs.statSync(f).mtimeMs < SAMPLE_GAP_MS) return; } catch {}
  try { addSample(f, { at: Date.now(), used }); } catch {}
}

// Her leverage for the goal on record: the free-agent token total the TOKENS
// section shows for the goal, per 1% of her own session spent since it began.
export function leverageView(s, tokens) {
  return leverage({ tokens: tokens ?? null, spentPct: sessionSpent(readSamples(leverageFile(), s.goal?.startedAt)) });
}

// The per-goal leverage trend for the board's calm line: the last ~10 finished
// goals' free-agent tokens per 1% of her session (the kind:"goal" records
// constance-outcomes.mjs appends), plus the 10M target. Only goals whose perPct
// could be measured appear — an unmeasurable goal has no number to trend. A
// missing or broken outcomes file yields an empty trend, never a thrown status.
function goalTrendView() {
  try {
    const goals = readGoalOutcomes(store.dir).slice(-10);
    return { perPct: goals.map((g) => g.perPct).filter((n) => Number.isFinite(n)), target: TARGET_PER_PCT };
  } catch { return { perPct: [], target: TARGET_PER_PCT }; }
}

// wall.json as stored, expiry ignored: resumePlan needs the stated reset time
// even in the minute after it (readWall returns null there).
export function wallJson() {
  try { return JSON.parse(fs.readFileSync(wallFile(store.dir), "utf8")); } catch { return null; }
}

// The progress ping's inputs, shared by status (the Now line) and the driver
// heartbeat (the throttled notify): Devin's share of the goal's tokens, her
// Session window now vs at goal start, and how many copies are running.
// null while no goal is active — there is no pace to report then.
function progressArgs(s, p, tv) {
  const g = s.goal;
  if (!g || !["running", "paused"].includes(g.status)) return null;
  const sess = (p?.windows || []).find((w) => w.title === "Session");
  const usedPct = Number.isFinite(sess?.used) ? sess.used * 100 : NaN;
  const spent = sessionSpent(readSamples(leverageFile(), g.startedAt));
  const devin = (tv.goal?.byAgent || []).find((a) => a.agent === "devin");
  return { devinTokens: devin?.tokens ?? null, sessionUsedPct: usedPct, sessionStartPct: usedPct - spent,
    copiesRunning: s.jobs.filter((j) => j.copy && (j.status === "running" || j.status === "waiting")).length };
}

// ---------------------------------------------------------------- ratio report
// End-of-goal ratio report (constance-ratio-report.mjs): free-worker tokens per
// 1% of her session, Opus routing by step, average copies and idle
// slot-minutes. The driver heartbeat drops one copies-running sample into her
// state dir (ratio-samples.jsonl); afterGoal turns the goal's jobs, its 'route'
// log lines and those samples into the report, appends it to history.jsonl
// and keeps its lesson lines.
const ratioSamplesFile = () => path.join(store.dir, "ratio-samples.jsonl");
const ROUTE_STEP = { plan: "planning", spec: "specs", review: "reviews", "review-failed": "reviews", fix: "fixes", conflict: "fixes" };

export function sampleCopiesRunning() {
  const s = store.read();
  const copiesRunning = s.jobs.filter((j) => j.copy && (j.status === "running" || j.status === "waiting")).length;
  const f = ratioSamplesFile();
  fs.appendFileSync(f, JSON.stringify({ at: Date.now(), copiesRunning }) + "\n");
  const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
  if (lines.length > 4000) writeAtomic(f, lines.slice(-4000).join("\n") + "\n");
  // The Devin-slot sampler (constance-slotsampler.mjs): one slots.jsonl line per
  // beat so the Devin metric can be scored after the fact. Devin copies only —
  // the pool it measures is Devin's session pool.
  try {
    const g = s.goal;
    let readyQueued = 0;
    if (g && g.dir) {
      const busyFiles = s.jobs.filter((j) => ["held", "waiting", "running"].includes(j.status)).flatMap((j) => j.files || []);
      readyQueued = readyTasks(g.dir, { busyFiles, goal: g.id }, store.dir).length;
    }
    const devinCopy = (j) => j.agent === "devin" && j.copy;
    slotAppend(store.dir, slotSample({
      running: s.jobs.filter((j) => devinCopy(j) && (j.status === "running" || j.status === "waiting")).length,
      readyQueued,
      inReview: s.jobs.filter((j) => j.agent === "devin" && j.status === "finished").length,
      poolMax: limitOf("devin"),
      constanceRunning: !!g && g.status === "running",
      limitPaused: !!g && g.status === "paused",
    }));
    // The Devin-slot metric (constance-devinmetric.mjs): the same snapshot,
    // one metric.jsonl line per beat, so today() stops saying "not available".
    devinMetricAdd(store.dir, devinMetricSample({ goal: g, jobs: s.jobs, ready: readyQueued, max: limitOf("devin") }));
  } catch {}
}

// Her Session window's used share right now, in percent (null when unreadable).
function sessionPctNow() {
  const w = (paceNow(readData())?.windows || []).find((x) => x.title === "Session");
  return Number.isFinite(w?.used) ? w.used * 100 : null;
}

export function ratioReportFor(g) {
  const s = store.read();
  const jobs = s.jobs.filter((j) => j.goal === g.id).map((j) => ({
    ...j, verdict: j.status === "accepted" || j.status === "merged" ? "accept" : j.status === "sent back" ? "send-back" : "review",
  }));
  const routes = store.readLog(5000)
    .filter((l) => l.kind === "route" && l.model && Number(l.at) >= (g.startedAt || 0))
    .map((l) => ({ step: ROUTE_STEP[l.step] || l.step, model: l.model }));
  const samples = readSamples(ratioSamplesFile(), g.startedAt);
  const end = sessionPctNow();
  const spent = sessionSpent(readSamples(leverageFile(), g.startedAt));
  const start = end !== null ? Math.max(0, end - spent) : null;
  const slots = Object.keys(PUBLISHED_MAX).reduce((n, a) => n + limitOf(a), 0);
  const report = ratioReport({ goal: g, jobs, routes, samples, sessionStartPct: start, sessionEndPct: end, sessionSpentPct: spent, slots });
  for (const l of saveReport(store.dir, report)) addLesson(l, store.dir);
}

// The red host-level banner's feed (PanelHostBanner.qml `levels`): every
// constanceSandboxLevels entry at level "host" that is still in force — the
// same resolveLevel/validateEntry rules the launcher uses decide "active", so
// an expired or malformed entry never reaches the panel. Each row is
// {agent, folder, expiresAt, exposes, promisesLost}; `promisesLost` is
// describe()'s brokenPromises under the name the QML reads.
function hostLevelsView(settings) {
  const list = Array.isArray(settings?.constanceSandboxLevels) ? settings.constanceSandboxLevels : [];
  const now = Date.now();
  const rows = [];
  for (const e of list) {
    if (!e || typeof e !== "object" || e.level !== "host") continue;
    const agent = typeof e.agent === "string" ? e.agent.trim() : "";
    const project = typeof e.project === "string" ? e.project.trim() : "";
    if (!agent || agent === "*" || !project || project === "*") continue;
    const opts = { home: ENV.HOME, project };
    let r;
    try { r = resolveLevel(settings, agent, project, now, opts); } catch { continue; }
    if (r?.level !== "host" || validateEntry(e, now, opts).length) continue;
    const d = describeLevel(e);
    rows.push({ agent, folder: project, expiresAt: r.expiresAt ?? e.expiresAt ?? null,
      exposes: d.exposes, promisesLost: d.brokenPromises });
  }
  return rows;
}

// status.milk: the slider's policy plus the step it sits on (name, one-line
// description) and the five steps themselves, so the panel can caption the
// knob without duplicating bin/constance-milk.mjs. Additive fields only.
function milkStatus() {
  const v = readMilk(readSettings());
  const step = milkStep(v);
  return { ...milkPolicy(v), autoTakeover: autoTakeoverOn(v), stepName: step.name, stepDescription: step.description,
    steps: MILK_STEPS.map((s) => ({ name: s.name, value: s.value, description: s.description })) };
}

// The goal pause's plain reason and one next step, carried inside `goal` as
// `pause` so both the full payload and `status --brief` show it (the brief's
// shape is pinned by constance-statusspeed.test.mjs — no new top-level keys).
// A paused goal retries by itself (constance-reasons "paused"); a needs-owner
// stop waits on the owner. null when the goal isn't paused or waiting.
function goalPauseView(g) {
  if (!g || typeof g !== "object") return null;
  if (g.needsOwner) return { reason: String(g.needsOwner), next: "answer it, then the queue moves on" };
  if (g.status === "paused") {
    const r = reasonFor("paused");
    return { reason: g.pauseReason || "waiting for a reset", next: r ? r.next : null };
  }
  return null;
}

export function statusPayload() {
  hooks.sweep();   // the panel's 3 s poll is what notices done files and starts self-merges; sweep() already fills slots
  const records = keepTokens();
  const s = store.read(), d = readData();
  const p = paceNow(d);
  sampleLeverage(p);
  const tv = tokensView(s, d, records);
  const pargs = progressArgs(s, p, tv);
  // judge() tags every skip with reasonKey/next (bin/constance-reasons.mjs);
  // normalize the two keys to null so the panel always finds them — an
  // available agent carries neither.
  const agents = judged(d).map((a) => ({ ...a, reasonKey: a.reasonKey ?? null, next: a.next ?? null }));
  const board = boardView(s, d, records, p, agents);
  const pline = pargs ? progressLine({ ...pargs, target: TARGET_PER_PCT }) : "";
  if (pline) board.now += ` · ${pline}`;
  lastProgressArgs = pargs;
  const copies = hooks.copiesView(s);
  // The multi-instance dashboard row (constance-overview.mjs read()): one row
  // per instance state dir that exists — A is the base constance dir, B/C the
  // -b/-c siblings, the same naming constance-ctx uses for CONSTANCE_INSTANCE.
  // Missing dirs are skipped, never created; a broken jobs.json still yields an
  // idle row. poolMax is Devin's effective copy limit; metricToday is
  // devinmetric's today() filledPct — null ("not available") when the instance
  // has no metric.jsonl samples today.
  const devinPool = Array.isArray(copies) ? copies.find((c) => c.agent === "devin") : null;
  const instDirs = INSTANCES.map((id) => ({ id, stateDir: instStateDir(id, jobsStateDir()) }))
    .filter((e) => fs.existsSync(e.stateDir));
  let metricToday = null;
  try { metricToday = devinMetricToday(store.dir)?.filledPct ?? null; } catch {}
  const overviewView = overviewRead(instDirs, {
    poolMax: devinPool?.limit ?? limitOf("devin"),
    metricToday,
  });
  // The brain picker the panel shows: the live pick (wanted vs ok), the model it
  // would run on (the non-Claude brain's top model name, else her Claude model) and its milk label.
  const b = brainNow();
  let lead;
  try { lead = leadInfo(d); } catch (e) {
    lead = { needsConfirm: false, leadWhy: "", model: { id: null, name: null, why: `unknown: lead pick failed: ${e?.message || e}` }, options: [] };
  }
  const brain = { id: b.id, name: b.name, wanted: b.wanted, ok: b.ok, why: b.why || "",
    model: b.id !== "claude" ? (brainTop(d, b)?.name || "") : modelName(s.goal?.model || "opus"),
    milkLabel: milkLabel(b.id), lead };
  // Active host-level entries for PanelHostBanner; a read failure is a calm
  // empty list plus hostLevelsError, never a thrown status.
  let hostLevels = [], hostLevelsError = null;
  try { hostLevels = hostLevelsView(readSettings()); }
  catch (e) { hostLevelsError = String(e?.message || e); }
  const gp = goalPauseView(s.goal);
  const goal = s.goal && typeof s.goal === "object" && gp ? { ...s.goal, pause: gp } : s.goal;
  return { goal, board, progress: { line: pline }, tokens: tv, jobs: s.jobs.map(({ prompt, guardBefore, ...j }) => j), agents, pace: p, brain,
    leverage: leverageView(s, tv.goal?.total ?? null), goalTrend: goalTrendView(), milk: milkStatus(), practice: practiceMode(), guards: s.guards || {}, copies, overview: overviewView,
    hostLevels, hostLevelsError,
    queue: s.goal ? queueView(s.goal.dir, store.dir, s.goal.id) : [], signals: recentSignals(store.dir, 10), log: store.readLog(150) };
}

export function status() { out(statusPayload()); }

// `status --brief`: the lead's cheap mid-goal read; the panel keeps the full
// statusPayload() (and `remote`/`summary` keep their own views). Same sweep
// minus its fillSlots() pass — a read must never launch handouts or run the
// collector — but the printed payload is built directly —
// the goal (its `handoff` memory stays in handoff.md), the checklist, the
// practice flag, each in-flight job as {id, agent, item, title, status}, and
// a per-status count of the ended ones. Logs, signals, agents, pace, tokens,
// board, queue and overview stay panel-only; `C job ID` has any single job's
// full body. On a goal with hundreds of finished jobs this is a few KB
// instead of the ~1 MB the full payload prints.
const BRIEF_IN_FLIGHT = new Set(["waiting", "running", "held"]);

export function statusBrief() {
  hooks.sweep({ fill: false });   // a read never fills slots: that would run the collector and could hand work out
  const s = store.read();
  const jobs = [], closed = {};
  for (const j of s.jobs || []) {
    if (BRIEF_IN_FLIGHT.has(j.status)) {
      jobs.push({ id: j.id, agent: j.agent ?? null, item: Array.isArray(j.items) && j.items.length ? j.items : null,
        title: j.title || String(j.task || "").replace(/\s+/g, " ").trim().slice(0, 80), status: j.status });
    } else {
      const st = j.status || "?";
      closed[st] = (closed[st] || 0) + 1;
    }
  }
  const goal = s.goal && typeof s.goal === "object" ? { ...s.goal } : s.goal;
  if (goal && typeof goal === "object") {
    delete goal.handoff;
    const gp = goalPauseView(s.goal);
    if (gp) goal.pause = gp;
  }
  out({ goal, checklist: checklist(s.goal, asAccepted(s.jobs)), practice: practiceMode(), jobs, closed });
}
