// Constance's wait log: why each queued task is still waiting, and a state
// file so a reason is reported only when it changes.
//
// waitReasons(tasks, { runningFiles, freeSlots, agentsAvailable }) scans the
// waiting tasks oldest-first like constance-queue's scanTasks() does: a task
// waits on an earlier task that claimed its files, on a file a running job
// owns, on its agent being unavailable or out of slots, or on the last free
// slot being gone. Ready tasks claim their files and spend their slot so a
// later task sees them taken; only tasks that cannot start get a reason.
//
//   tasks             [{ id, files: [], agent, blockedBy }] — queue tasks;
//                     `blockedBy` (or `waitsOn`) names a task this one waits on.
//   runningFiles      who owns each busy file: a Map file -> job, a plain
//                     { file: job } object, or jobs { id, files } / { file, job }.
//   freeSlots         copy slots still free overall (a ready task spends one),
//                     or { agent: slots } per agent.
//   agentsAvailable   { agent: true | false | n | { available, freeSlots } }.
//                     Left out, agent checks are skipped entirely.
//
// Returns [{ taskId, reason }] with reason one of "file clash with job N",
// "no free slot", "agent X unavailable" or "blocked by task N".
//
// note(dir, reasons) keeps taskId -> reason in <dir>/waitlog.json and returns
// only the entries whose reason is new or changed since the last call;
// entries for tasks no longer waiting are dropped. A missing or broken state
// file just means everything current is reported once.
import fs from "node:fs";
import path from "node:path";
import { stateDir } from "./constance-jobs.mjs";

const idOf = (t) => (t && typeof t === "object" ? (t.id ?? t.taskId) : t);
const filesOf = (t) => (Array.isArray(t?.files) ? t.files.filter(Boolean).map(String) : []);
const agentOf = (t) => String(t?.agent || "");
const waitsOn = (t) => t?.blockedBy ?? t?.waitsOn ?? t?.blocked_by ?? null;
const asNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// file -> job label, from any of the runningFiles shapes above.
function fileOwners(runningFiles) {
  const owners = new Map();
  const put = (f, job) => { if (f) owners.set(String(f), job ?? "?"); };
  if (!runningFiles) return owners;
  if (runningFiles instanceof Map) { for (const [f, j] of runningFiles) put(f, j); return owners; }
  if (Array.isArray(runningFiles)) {
    for (const e of runningFiles) {
      if (!e) continue;
      if (typeof e === "string") { put(e, "?"); continue; }
      const files = Array.isArray(e.files) ? e.files : [e.file].filter(Boolean);
      const job = e.job ?? e.jobId ?? e.id ?? "?";
      for (const f of files) put(f, job);
    }
    return owners;
  }
  if (typeof runningFiles === "object") for (const [f, j] of Object.entries(runningFiles)) put(f, j);
  return owners;
}

// agent -> { available, slots } (slots Infinity when the entry carries none),
// or null when agentsAvailable was not given.
function agentTable(agentsAvailable, freeSlots) {
  if (agentsAvailable == null && freeSlots == null) return null;
  const m = new Map();
  const add = (a, v) => {
    if (v && typeof v === "object") m.set(a, { available: v.available !== false, slots: asNum(v.freeSlots ?? v.free ?? v.slots) || Infinity });
    else if (typeof v === "number") m.set(a, { available: v > 0, slots: v });
    else m.set(a, { available: !!v, slots: Infinity });
  };
  if (agentsAvailable && typeof agentsAvailable === "object") for (const [a, v] of Object.entries(agentsAvailable)) add(a, v);
  if (freeSlots && typeof freeSlots === "object") for (const [a, v] of Object.entries(freeSlots)) if (!m.has(a)) add(a, v);
  return m;
}

export function waitReasons(tasks, { runningFiles, freeSlots, agentsAvailable } = {}) {
  const owners = fileOwners(runningFiles);
  const agents = agentTable(agentsAvailable, freeSlots);
  let total = typeof freeSlots === "number" ? Math.max(0, Math.floor(freeSlots)) : Infinity;
  const claimed = new Map(); // file -> taskId of an earlier ready task
  const out = [];
  for (const t of tasks || []) {
    if (!t || typeof t !== "object") continue;
    const taskId = idOf(t), files = filesOf(t), agent = agentOf(t), blocked = waitsOn(t);
    let reason = "";
    if (blocked != null && blocked !== "") reason = `blocked by task ${blocked}`;
    else {
      const clash = files.find((f) => owners.has(f));
      if (clash) reason = `file clash with job ${owners.get(clash)}`;
      else {
        const held = files.find((f) => claimed.has(f));
        if (held) reason = `blocked by task ${claimed.get(held)}`;
      }
    }
    if (!reason && agents) {
      if (agent) {
        const a = agents.get(agent);
        if (!a || !a.available) reason = `agent ${agent} unavailable`;
        else if (a.slots <= 0) reason = "no free slot";
      } else {
        const pick = [...agents].find(([, a]) => a.available && a.slots > 0);
        if (agents.size && !pick) reason = "no free slot";
      }
    }
    if (!reason && total <= 0) reason = "no free slot";
    if (reason) { out.push({ taskId, reason }); continue; }
    for (const f of files) claimed.set(f, taskId);
    total--;
    if (agents && agent) {
      const a = agents.get(agent);
      if (a && Number.isFinite(a.slots) && a.slots > 0) a.slots--;
    } else if (agents) {
      const pick = [...agents].find(([, a]) => a.available && a.slots > 0);
      if (pick && Number.isFinite(pick[1].slots)) pick[1].slots--;
    }
  }
  return out;
}

const waitlogFile = (dir) => path.join(dir, "waitlog.json");

// taskId -> last reported reason, from <dir>/waitlog.json; {} on any problem.
function readWaitlog(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(waitlogFile(dir), "utf8"));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

// Report only the reasons that are new or changed since the last call, and
// forget tasks that are no longer waiting. State is a small JSON map written
// atomically; a missing or broken file just reports everything once.
export function note(dir = stateDir(), reasons = []) {
  const prev = readWaitlog(dir);
  const next = {};
  const changed = [];
  for (const r of reasons || []) {
    if (!r || typeof r !== "object") continue;
    const taskId = r.taskId ?? r.id;
    if (taskId == null || taskId === "") continue;
    const reason = String(r.reason || "");
    next[String(taskId)] = reason;
    if (prev[String(taskId)] !== reason) changed.push({ taskId, reason });
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = waitlogFile(dir) + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, waitlogFile(dir));
  } catch {}
  return changed;
}
