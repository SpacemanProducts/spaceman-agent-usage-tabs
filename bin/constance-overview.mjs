// The multi-instance dashboard row data: one row per Constance instance (A, B, C, ...)
// showing its goal, checklist progress, what it's working on now and how much of the
// shared Devin pool it holds. Pure functions; the panel only formats.
//
//   overview({instances, poolMax, metricToday}) -> {rows, totalRunning, poolMax, metric}
//   read(stateDirs, opts) -> the same overview built from each instance's jobs.json
//
// An instance is {id, dir, goal, status, items, jobs}: id its letter, dir the project
// folder (display only — the goal's own dir wins when present), goal the goal object or
// text from jobs.json, status/items/jobs optional overrides. A missing or broken
// jobs.json yields an idle row, never a throw.
import fs from "node:fs";
import { copiesFor } from "./constance-ramp.mjs";
import path from "node:path";
import { checklist } from "./constance-checklist.mjs";

const clip = (t, n) => { const s = String(t || "").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
const firstLine = (t) => String(t || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
const texts = (items) => (Array.isArray(items) ? items : []).map((x) => (typeof x === "string" ? x : String(x?.text ?? x ?? "")).trim()).filter(Boolean);

// goal may be the stored goal object, its text, or null; status/items on the instance
// itself win over the goal's own fields.
function normGoal(inst) {
  const g = inst?.goal;
  if (!g) {
    // No stored goal, but the caller still knows status/items: keep them visible.
    if (!inst?.status && !texts(inst?.items).length) return null;
    return { text: "", items: texts(inst?.items), status: inst?.status || "" };
  }
  const base = typeof g === "string" ? { text: g } : g;
  if (typeof base !== "object") return null;
  const items = texts(inst?.items).length ? texts(inst.items) : (Array.isArray(base.items) ? texts(base.items) : undefined);
  const status = inst?.status || base.status || "";
  return { ...base, text: base.text ?? "", items, status };
}

// "running" | "paused" | "done" | "idle". Only a live or finished goal shows anything
// but idle; a stopped/failed/absent goal leaves the instance free.
const STATE = { running: "running", paused: "paused", done: "done" };

// The lowest-numbered open item (state not "done") that has a running job, else the
// first open item. Returns the checklist item ({n, text, state, ...}) or null.
function currentItem(list, jobs) {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const open = list.items.filter((x) => x.state !== "done");
  const running = open.filter((x) => (x.jobs || []).some((id) => byId.get(id)?.status === "running"));
  return running[0] || open[0] || null;
}

function row(inst) {
  const jobs = Array.isArray(inst?.jobs) ? inst.jobs : [];
  const goal = normGoal(inst || {});
  const dir = String(inst?.dir || goal?.dir || "");
  const list = goal ? checklist(goal, jobs) : { items: [], done: 0, total: 0 };
  return {
    id: String(inst?.id ?? ""),
    state: STATE[goal?.status] || "idle",
    folder: dir ? `${path.basename(dir)} (${dir})` : "",
    goal: clip(firstLine(goal?.text), 80),
    itemsDone: `${list.done} of ${list.total}`,
    currentItem: currentItem(list, jobs),
    devinsRunning: jobs.filter((j) => j.status === "running" && j.agent === "devin").length,
  };
}

// metricToday: a percent number, {pct|percent|usedPct}, {used, limit|total}, or
// anything else -> "not available".
function metricPct(metricToday) {
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  if (typeof metricToday === "number") { const x = n(metricToday); if (x !== null) return Math.round(x); }
  if (metricToday && typeof metricToday === "object") {
    for (const k of ["pct", "percent", "usedPct", "value"]) { const x = n(metricToday[k]); if (x !== null) return Math.round(x); }
    const used = n(metricToday.used), limit = n(metricToday.limit ?? metricToday.total);
    if (used !== null && limit !== null && limit > 0) return Math.round((100 * used) / limit);
  }
  return "not available";
}

export function overview(opts = {}) {
  const { instances = [], poolMax = copiesFor("devin"), metricToday = null } = opts && typeof opts === "object" ? opts : {};
  const rows = (Array.isArray(instances) ? instances : []).map(row);
  return {
    rows,
    totalRunning: rows.reduce((n, r) => n + r.devinsRunning, 0),
    poolMax: Number.isFinite(Number(poolMax)) && Number(poolMax) >= 0 ? Math.floor(Number(poolMax)) : copiesFor("devin"),
    metric: metricPct(metricToday),
  };
}

// One entry per instance: a state-dir path string, or {id, dir|stateDir|path, projectDir?}.
// Reads <dir>/jobs.json ({goal, jobs} per constance-jobs.mjs); anything unreadable is an
// idle instance. opts ({poolMax, metricToday}) are passed through to overview().
export function read(stateDirs, opts = {}) {
  const instances = (Array.isArray(stateDirs) ? stateDirs : []).map((e) => {
    const obj = typeof e === "string" ? { dir: e } : (e && typeof e === "object" ? e : {});
    const stateDir = String(obj.stateDir || obj.state || obj.dir || obj.path || "");
    const id = String(obj.id || (stateDir ? path.basename(stateDir) : ""));
    let data = { goal: null, jobs: [] };
    try {
      const d = JSON.parse(fs.readFileSync(path.join(stateDir, "jobs.json"), "utf8"));
      data = { goal: d?.goal ?? null, jobs: Array.isArray(d?.jobs) ? d.jobs : [] };
    } catch {}
    const g = data.goal && typeof data.goal === "object" ? data.goal : null;
    return {
      id,
      dir: String(obj.projectDir || obj.project || g?.dir || ""),
      goal: g || (typeof data.goal === "string" ? data.goal : null),
      status: g?.status || "",
      items: Array.isArray(g?.items) ? g.items : [],
      jobs: data.jobs,
    };
  });
  return overview({ instances, ...opts });
}
