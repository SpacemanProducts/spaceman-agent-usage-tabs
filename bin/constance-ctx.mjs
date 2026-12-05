// constance-ctx.mjs — the shared state and small helpers every constance.mjs
// module needs: her store, the argv/stdout helpers, settings and agent data,
// the brain/pacing helpers and the job-file helpers. Modules import this
// file, never constance.mjs itself (that would be an import cycle).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { judgeAll, LAUNCH } from "./constance-agents.mjs";
import { pickDevinModel } from "./devin-model.mjs";
import { readLiveFree } from "./free-models.mjs";
import { copyLimit } from "./constance-ramp.mjs";
import { pace } from "./constance-pace.mjs";
import { pickBrain, topModel, brainLimits, BRAINS } from "./constance-brain.mjs";
import { defaultBrain, leadModel } from "./constance-leadpick.mjs";
import { loadCatalog } from "./model-catalog.mjs";
import { planIsLarge } from "./constance-planroute.mjs";
import { bwrapWorks, sandboxProblem } from "./constance-sandbox.mjs";
import { OPUS } from "./constance-takeover.mjs";
import { openStore, doneFile, stateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";
import { holdsSession } from "./constance-slots.mjs";
import { planSpare } from "./constance-spare.mjs";
import { openItems as openBacklog } from "./constance-backlog.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// SELF is constance.mjs's own path (this file sits next to it in bin/): the
// driver, watcher and self-merge children are all `node <SELF> <command>`.
export const SELF = path.join(HERE, "constance.mjs");
export { HERE };
export const ENV = { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH || ""}` };
// CONSTANCE_INSTANCE=A|B|C runs this Constance on its own state dir
// (constance-instances.stateDir: A keeps the base dir, B/C get -b/-c
// siblings). Unset — or anything else — keeps today's dir exactly.
const instId = INSTANCES.includes(process.env.CONSTANCE_INSTANCE) ? process.env.CONSTANCE_INSTANCE : "";
const base = openStore(instId ? instStateDir(instId, stateDir()) : stateDir());
export const STATE = path.dirname(base.dir);   // <state>/omarchy/agent-usage-tabs
// jobs.json is hand-editable state: a null job entry or a goal/guards value that
// isn't an object would crash readers and writers alike. Every read and update
// sees only well-shaped entries — bad ones are skipped, never wiped by a crash.
const cleanState = (s) => {
  if (s && typeof s === "object") {
    s.jobs = (Array.isArray(s.jobs) ? s.jobs : []).filter((j) => j && typeof j === "object");
    if (!s.goal || typeof s.goal !== "object" || Array.isArray(s.goal)) s.goal = null;
    if (!s.guards || typeof s.guards !== "object") s.guards = {};
  }
  return s;
};
export const store = { ...base, read: () => cleanState(base.read()), update: (fn) => base.update((s) => fn(cleanState(s))) };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function arg(name, fallback = "") { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? fallback : fallback; }
export function out(x) { process.stdout.write(typeof x === "string" ? x + "\n" : JSON.stringify(x, null, 2) + "\n"); }
export function fail(msg) { process.stderr.write(msg + "\n"); process.exit(1); }

// Small state files are rewritten through a temp file in the same folder + rename, so a
// concurrent reader never sees a torn file; the temp is removed if the rename fails.
export function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// A pid is ours only if it is alive and its command line still names what we started.
export function alive(pid, needle = "") {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); } catch { return false; }
  if (!needle) return true;
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(needle); } catch { return false; }
}
export const claudeOf = (d) => (d.agents || []).find((a) => a.id === "claude");   // takeover always runs Claude
export function killGroup(pid, sig = "SIGTERM") { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} } }
// The CLI a job's process runs: its agent's, or Claude Code's once Opus took it over.
export const cliOf = (j) => (j.handedFrom ? OPUS.cli : LAUNCH[j.agent]?.cli || "");

// data.json is collector output but still just a file on disk: a payload that
// isn't an object, or an agents list holding non-object entries, reads as no
// data rather than crashing every command that uses it.
export function readData() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(STATE, "data.json"), "utf8"));
    if (!d || typeof d !== "object" || Array.isArray(d)) return { agents: [] };
    return { ...d, agents: (Array.isArray(d.agents) ? d.agents : []).filter((a) => a && typeof a === "object" && !Array.isArray(a)) };
  } catch { return { agents: [] }; }
}
// Fresh numbers before a handoff: run the collector when data.json is over 5 minutes old (same sound
// settings as the panel's own runs).
export function freshData() {
  let d = readData();
  if (Date.now() - (Number(d.generatedAt) || 0) > 5 * 60e3) {
    let vol = 60; try { const s = JSON.parse(fs.readFileSync(path.join(STATE, "settings.json"), "utf8")); vol = s.resetSound === false ? 0 : Number(s.resetVolume ?? 60); } catch {}
    spawnSync("node", [path.join(HERE, "collect.mjs"), "--notify", "95", "--volume", String(vol)], { env: ENV, stdio: "ignore", timeout: 120e3 });
    d = readData();
  }
  return d;
}
// Her planning brain (constance-brain.mjs): Claude Code by default, or another
// agent's CLI when the owner picked it and it passed its opt-ins. With no owner pick the
// smart lead pick (constance-leadpick.defaultBrain) chooses from what data.json detected —
// but the winner still goes through pickBrain, so every opt-in (keyring/unsandboxed) applies
// and a refused pick falls back to Claude exactly like an unset setting does. brainOf()/
// paceNow() hand pace() the brain's own limits — for agy that's only the quota pool her
// chosen model burns, renamed to plain Session/Weekly so the pacing windows line up with
// Claude's.
const LEAD_AGENTS = ["claude", "codex", "grok", "antigravity", "copilot"];
export const brainNow = () => {
  const settings = readSettings();
  if (settings.constanceBrain) return { ...pickBrain(settings), needsConfirm: false, leadWhy: "" };
  const d = readData(), catalog = loadCatalog();
  const detected = LEAD_AGENTS.map((id) => {
    const a = agentOf(d, id);
    const planId = a?.planDetect?.plan;
    const entry = planId
      ? (catalog.agents?.[id]?.plans || []).find((p) => p && (p.id === planId || p.name === planId))
      : null;
    return {
      agent: id,
      signedIn: !!a && a.signedIn !== false && a.installed !== false,
      plan: planId ? { id: planId, priceUsdMonth: Number.isFinite(entry?.priceUsdMonth) ? entry.priceUsdMonth : 0 } : null,
    };
  });
  const pick = defaultBrain(settings, detected);
  return { ...pickBrain({ ...settings, constanceBrain: pick.brain }), needsConfirm: pick.needsConfirm, leadWhy: pick.why };
};
export const agentOf = (d, id) => (d.agents || []).find((a) => a.id === id);
export const capId = (id) => String(id || "").replace(/^./, (c) => c.toUpperCase());
// Any non-Claude brain burns its own agent's top model; Claude keeps her goal model. The
// lead pick (constance-leadpick.leadModel) chooses it from the catalog's lead preferences,
// skipping a preference whose quota pool is >=80% used; with no live pick it falls back to
// topModel exactly as before.
export const brainTop = (d, b) => {
  if (b.id === "claude") return null;
  const a = agentOf(d, b.id);
  const lead = leadModel(b.id, a?.models || [], readSettings(), {
    catalog: loadCatalog(),
    pools: (a?.limits || []).map((l) => ({ title: l?.title, percent: l?.percent })),
  });
  // No lead model: fall back to topModel, but keep leadModel's honest "why" when that is empty too.
  return lead.id != null ? lead : (topModel(a, readSettings()) || (lead.why ? { id: null, name: null, why: lead.why, options: lead.options || [] } : null));
};
// What statusview needs for the smart lead pick: whether the automatic brain choice still
// waits on the owner's confirmation, why it was picked, and the model/options leadModel chose.
export function leadInfo(d) {
  const b = brainNow();
  // A Claude lead has no brainTop (her limits are the plan's own); name the goal model it runs
  // and say why there is no list, never a bare "unknown".
  const top = b.id === "claude"
    ? { id: brainModel(d, b), name: null, why: "Claude Code reports no live model list; the Lead Chef runs the goal model", options: [] }
    : brainTop(d, b);
  return {
    needsConfirm: b.needsConfirm === true,
    leadWhy: b.leadWhy || "",
    model: { id: top?.id ?? null, name: top?.name ?? null, why: top?.why || "" },
    options: Array.isArray(top?.options) ? top.options : [],
  };
}
export const brainName = (d, b) => (b && b.id !== "claude" ? (agentOf(d, b.id)?.name || capId(b.id)) : "Claude");
export const brainCli = (id) => (BRAINS[id]?.cli || "claude");
// The model one brain run spawns with: a non-Claude brain's picked model id, else her Claude model.
export function brainModel(d, b) {
  if (b.id !== "claude") return brainTop(d, b)?.id || "";
  return store.read().goal?.model || "opus";
}
export function brainOf(d) { const b = brainNow(); return brainLimits(d, b.id, brainTop(d, b)); }
export function paceNow(d) {
  const b = brainNow();
  return pace(brainLimits(d, b.id, brainTop(d, b)), Date.now(), undefined, { name: brainName(d, b) });
}

// Agents the owner lets reach the desktop keyring from inside the sandbox
// (settings.json constanceKeyringAgents; none by default — see constance-sandbox.mjs).
export function keyringAgents() {
  try { const v = JSON.parse(fs.readFileSync(path.join(STATE, "settings.json"), "utf8")).constanceKeyringAgents; return Array.isArray(v) ? v.map(String) : []; }
  catch { return []; }
}
// Why an agent can't run sandboxed right now ("" when it can): judge() refuses it otherwise.
export function boxProblem(id) {
  if (!LAUNCH[id]) return "";
  if (!bwrapWorks()) return "bubblewrap (bwrap) is missing or can't run here";
  return sandboxProblem(id, keyringAgents());
}
// pickDevinModel()'s verdict for the current data, or undefined (no cached live
// list, or anything threw). judged() and the Devin launch both use it, so the model
// that made Devin available is the model it is launched on.
export function devinPickNow(d = readData(), now = Date.now()) {
  try {
    const cat = loadCatalog();
    let liveModels = null;
    try {
      const ms = JSON.parse(fs.readFileSync(path.join(STATE, "live-models.json"), "utf8"))?.devin?.models;
      if (Array.isArray(ms)) liveModels = ms.filter((m) => m && m.id).map((m) => ({ id: m.id, name: m.name ?? m.id }));
    } catch {}
    const da = agentOf(d, "devin");
    const limitsReadable = !!(da && Array.isArray(da.limits) && da.limits.length && !da.cantRead && !da.unsure);
    if (liveModels && liveModels.length)
      return pickDevinModel({ catalog: cat && !cat.error ? cat : null, liveModels, now, settings: readSettings(), limitsReadable, liveFree: readLiveFree(STATE, "devin") });
  } catch {}
  return undefined;
}
export const judged = (d) => {
  const now = Date.now();
  // Devin's verdict comes from pickDevinModel (bin/devin-model.mjs): the
  // catalog's freeWindows checked against the model ids the collector cached
  // in live-models.json. A missing piece is null, never invented; a throw
  // leaves devinPick unset so judge() keeps its DEVIN_FREE_UNTIL date check.
  // No cached live list means nothing to confirm a model against: pass no
  // devinPick, so a missing live-models.json never makes Devin unavailable.
  const devinPick = devinPickNow(d, now);
  let claudeWorker = false;
  try { claudeWorker = readSettings().constanceClaudeWorker === true; } catch {}
  const list = judgeAll(d, now, { sandbox: boxProblem, devinPick, claudeWorker });
  // While a non-Claude agent is her brain it doubles as a worker only when its detected plan is large
  // (planIsLarge, catalog/plan data only) and none of its limits is at 60% or more (a reserve for the lead).
  const brainId = brainNow().id;
  if (brainId !== "claude")
    for (const a of list) if (a.id === brainId) {
      const why = brainWorkerReason(agentOf(d, brainId));
      if (why) { a.available = false; a.reason = why; }
      else if (a.available) a.reason = `Lead Chef agent: its ${planName(planObjOf(agentOf(d, brainId)))} plan has room for workers too (a reserve is kept for the lead)`;
    }
  return list;
};

// Practice mode (the panel's switch, off unless the owner turns it on): a dry run. She still plans the goal and
// picks agents, but delegate() only writes each handoff's agent, reason and full prompt into the log —
// nothing launches and nothing changes. Missing or unreadable settings.json means practice is off.
export function readSettings() {
  try { return JSON.parse(fs.readFileSync(path.join(STATE, "settings.json"), "utf8")) || {}; } catch { return {}; }
}
export const limitOf = (agent) => copyLimit(agent, readSettings());
export function practiceMode() {
  try { return JSON.parse(fs.readFileSync(path.join(STATE, "settings.json"), "utf8")).constancePractice === true; }
  catch { return false; }
}

// The folder the agent actually worked in: a copy job's worktree, or the repo
// itself for ordinary jobs. j.dir stays the project repo so conflicts, the
// queue and reviews all talk about one place.
export const runDir = (j) => j.worktree || j.dir;

// Where a job's done file is read from: a copy's worktree, or the job's own
// sandbox tmp for a job that works in the project folder itself (inside the
// sandbox that tmp is /tmp — see handOut; a done file inside the project would
// count as a plugin change and reload the owner's shell).
// Jobs handed out since 1.50.2 (doneInTmp) write their done file in their own
// sandbox tmp, copies too: a worker can't write .constance/ anywhere. Older
// copies still running wrote theirs in the worktree.
export const jobDoneDir = (j) => (j.doneInTmp ? j.tmp : j.worktree || j.tmp) || runDir(j);
export const jobDoneFile = (j) => doneFile(jobDoneDir(j), j.id);

// A job's sandbox /tmp is only ever the folder handOut made for it; it goes when the job ends.
export function dropJobTmp(j) {
  const t = String(j.tmp || "");
  if (t.startsWith(path.join(os.tmpdir(), "constance-job-"))) { try { fs.rmSync(t, { recursive: true, force: true }); } catch {} }
}

// Job tmp folders can hold a keyring login file (constance-keyring-login.mjs
// writes one into the job tmp): dropJobTmp gets them when a job ends cleanly,
// but a crash between handOut's mkdtemp and the drop leaves orphans behind.
// sweepOrphanJobTmps removes every constance-job-* folder in tmpDir that no
// live job still references (j.tmp/j.tmpDir). A job in a terminal status does
// not protect its tmp — dropJobTmp already had its chance. Constance instances
// share os.tmpdir() but keep separate jobs.json files, so all constance-prefixed
// stores next to this one are read too: a sweep that only knew this jobs.json
// would delete another instance's running job's tmp, done file and all. Only real
// directories owned by this user go — symlinks and foreign entries are left
// alone — and nothing younger than minAgeMs is touched. Returns removed paths.
const JOB_TMP_DONE = new Set(["finished", "accepted", "sent back", "stopped", "conflict", "failed", "merged", "done", "refused"]);
const liveJobTmps = (jobs, into) => {
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || typeof j !== "object" || JOB_TMP_DONE.has(j.status)) continue;
    for (const f of [j.tmp, j.tmpDir]) if (f) into.add(path.resolve(String(f)));
  }
};
export function sweepOrphanJobTmps(store, { tmpDir = os.tmpdir(), minAgeMs = 60e3 } = {}) {
  const live = new Set();
  try { liveJobTmps(store.read().jobs, live); } catch {}
  if (typeof store.dir === "string") {
    const parent = path.dirname(store.dir);
    let entries = [];
    try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("constance")) continue;
      let jobs;
      try { jobs = JSON.parse(fs.readFileSync(path.join(parent, entry.name, "jobs.json"), "utf8")).jobs; } catch { continue; }
      liveJobTmps(jobs, live);
    }
  }
  const removed = [];
  let entries;
  try { entries = fs.readdirSync(tmpDir, { withFileTypes: true }); } catch { return removed; }
  for (const e of entries) {
    if (!e.name.startsWith("constance-job-")) continue;
    const p = path.join(tmpDir, e.name);
    if (live.has(path.resolve(p))) continue;
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) continue;
    if (minAgeMs > 0 && Date.now() - st.mtimeMs < minAgeMs) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); removed.push(p); } catch {}
  }
  return removed;
}

// The last `n` bytes of a file as text ("" when unreadable) — a job log can be
// megabytes, but only its tail can say the run finished.
export function tailFile(f, n = 8192) {
  try {
    const fd = fs.openSync(f, "r");
    try {
      const size = fs.fstatSync(fd).size, len = Math.min(n, size), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

// A self-merged job is already in the repo: wherever an accepted job counts
// (checklist ticks, goal history, the goal-end checks) a merged one counts the
// same — her later review only confirms it or reverts it.
export const asAccepted = (jobs) => jobs.map((j) => (j.status === "merged" ? { ...j, status: "accepted" } : j));

// Copies of one agent that still hold their slot: a copy counts while it
// holds a live agent session (constance-slots' holdsSession — waiting/running,
// plus a held copy mid-launch) or is parked 'held' — a parked copy already
// reserved its copy number, and without it claimCopy could hand that number
// to another job. A finished job frees its session the moment it lands even
// though its files stay claimed through review (lockedFiles elsewhere);
// merged, conflicted, accepted, sent-back and stopped jobs hold nothing.
export function copySlots(s, agent, dir) {
  return s.jobs.filter((j) => j.agent === agent && j.dir === dir && j.copy && (holdsSession(j) || j.status === "held"));
}

// Goal history: goal records only — the end-of-goal ratio report shares the
// file, marked by `kind`.
export const historyFile = () => path.join(store.dir, "history.jsonl");
export function readHistory() {
  let text = "";
  try { text = fs.readFileSync(historyFile(), "utf8"); } catch { return []; }
  return text.trim().split("\n").filter(Boolean).flatMap((l) => {
    try { const r = JSON.parse(l); return r && typeof r === "object" && !r.kind ? [r] : []; }
    catch { return []; }
  });
}

// Limits per agent for the spare-room planner: the agent's own meters, else its first account's.
export const limitsOf = (a) => ((a.limits || []).length ? a.limits : (a.accounts || []).find((x) => (x.limits || []).length)?.limits || []);
export function sparePlan(dir, d = freshData()) {
  const available = judged(d).filter((a) => a.available).map((a) => a.id);
  return planSpare({ agents: (d.agents || []).map((a) => ({ id: a.id, limits: limitsOf(a) })), available,
    backlog: dir ? openBacklog(dir) : [], settings: readSettings() });
}

// Why the brain's agent can't also be a worker right now, or null when it can (large plan, reserve kept).
const planName = (p) => String(p?.name || p?.label || p?.id || "large");
// The plan as an object: the collector writes agent.plan as a string label, so build it from
// planDetect + the catalog (as brainNow does). No object plan and no planDetect -> null (never guessed).
export function planObjOf(agent, catalog) {
  if (!agent) return null;
  if (agent.plan && typeof agent.plan === "object" && !Array.isArray(agent.plan)) return agent.plan;
  const planId = agent.planDetect?.plan;
  if (!planId) return null;
  let cat = catalog; try { if (!cat) cat = loadCatalog(); } catch { cat = null; }
  const entry = (cat?.agents?.[agent.id]?.plans || []).find((p) => p && (p.id === planId || p.name === planId));
  return { id: planId, name: entry?.name || planId, priceUsdMonth: Number.isFinite(entry?.priceUsdMonth) ? entry.priceUsdMonth : 0 };
}
export function brainWorkerReason(entry) {
  const plan = planObjOf(entry);
  if (!plan) return "it is her brain right now (plan unknown)";
  if (!planIsLarge(plan)) return "it is her brain right now (its plan is not large enough to share)";
  for (const l of Array.isArray(entry.limits) ? entry.limits : []) {
    const p = Number(l?.percent); if (l?.percent == null || !Number.isFinite(p)) continue;
    const pct = p <= 1 ? p * 100 : p;
    if (pct >= 60) return `it is her brain right now (keeping room for the lead: ${l.title || "a limit"} at ${Math.round(pct)}%)`;
  }
  return null;
}
