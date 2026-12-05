// constance-handouts.mjs — the handout and slot code split out of
// constance.mjs: the shared handOut() every delegate/queue/auto-retry goes
// through, launchJob() that starts a reserved job, the ready-queue slot
// filling (fillSlots + the backlog refill bookkeeping), held-copy release and
// the one-shot auto-retry of a copy that failed on its own. Shared state comes
// from constance-ctx.mjs — never constance.mjs (that would be an import cycle).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { launchCommand, accountEnv } from "./constance-agents.mjs";
import { EFFORTS, checkModel } from "./agy-headless.mjs";
import { roomForCopy, readMachine, memoryAllows, PUBLISHED_MAX } from "./constance-ramp.mjs";
import { handoffPrompt, doneFile, conflicts, stateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir, sharedDir, nextJobId, branchFor as instBranchFor, worktreeFor as instWorktreeFor, claimRepo, repoHolder } from "./constance-instances.mjs";
import { POOL_FILE } from "./constance-pool.mjs";
import { withLock } from "./constance-mergelock.mjs";
import { holdsSession } from "./constance-slots.mjs";
import { readProjectRules, rulesBlock, guardrailBlock } from "./constance-lessons.mjs";
import { fileCap, snapshot as guardSnapshot } from "./constance-guard.mjs";
import { scanTasks, waitNotes, finishTask, expireTasks, pendingTasks, queueView, addTask } from "./constance-queue.mjs";
import { markTaken, openItems as openBacklog } from "./constance-backlog.mjs";
import { refill } from "./constance-refill.mjs";
import { worktreeFor, branchFor } from "./constance-worktree.mjs";
import { sandboxLaunch } from "./constance-sandbox.mjs";
import { prepareLogin as keyringPrepareLogin } from "./constance-keyring-login.mjs";
import { resolveLevel } from "./constance-levels.mjs";
import { jobRecord, appendRecord, readLog as readJobLog } from "./constance-joblog.mjs";
import { insidePlugins } from "./constance-handoff.mjs";
import { secondTry, shouldAutoRetry, retrySpec } from "./constance-retry.mjs";
import { readScorecard, scoreRows, sizeHint } from "./constance-scorecard.mjs";
import { effectiveStrikes } from "./constance-strikes.mjs";
import { parseItemArg } from "./constance-checklist.mjs";
import { briefFor } from "./constance-brief.mjs";
import { safeGit } from "./constance-git.mjs";
import { projectDirProblem } from "./constance-projectdir.mjs";
import { isProtectedPath, cleanupRejected } from "./constance-landing.mjs";
import { store, ENV, STATE, arg, out, fail, writeAtomic, readData, readSettings, freshData, judged, limitOf, practiceMode, runDir, jobDoneFile, tailFile, copySlots, keyringAgents, agentOf, brainNow, brainTop, planObjOf } from "./constance-ctx.mjs";
import { routeJob } from "./constance-planroute.mjs";
import { loadCatalog } from "./model-catalog.mjs";
import { pickDevinModel } from "./devin-model.mjs";
import { readLiveFree } from "./free-models.mjs";
import { lastWorkingModel } from "./constance-modelprobe.mjs";
import { mayLaunchReal } from "./constance-firstrun.mjs";
import { readCliHelp, flagNotesFor } from "./constance-clihelp.mjs";

export { isProtectedPath, cleanupRejected };

export const normRel = (p) => String(p).replace(/^\.\//, "").replace(/\/+$/, "");

// B and C mint job ids, branches and worktrees through constance-instances so
// they never collide with A (or each other): ids come from the one shared
// counter and names carry the instance prefix. A — and an unset or unknown
// CONSTANCE_INSTANCE — keeps today's s.next ids and constance/job-N names.
const instId = INSTANCES.includes(process.env.CONSTANCE_INSTANCE) && process.env.CONSTANCE_INSTANCE !== "A" ? process.env.CONSTANCE_INSTANCE : "";
const mintJobId = (s) => instId
  ? nextJobId(sharedDir(stateDir()), INSTANCES.map((i) => instStateDir(i, stateDir())))
  : s.next++;
const wtFor = (jobId) => (instId ? instWorktreeFor(instId, jobId) : worktreeFor(jobId));
const brFor = (jobId) => (instId ? instBranchFor(instId, jobId) : branchFor(jobId));

// createWorktree() always names constance/job-N; a B/C job's recorded
// worktree/branch carry the instance prefix, so the worktree is made at the
// recorded paths (identical to createWorktree's for A, whose job fields hold
// the same values).
function createJobWorktree(repo, job) {
  const wt = job.worktree || worktreeFor(job.id), branch = job.branch || branchFor(job.id);
  safeGit(repo, ["worktree", "prune"]);
  if (fs.existsSync(wt)) {
    safeGit(repo, ["worktree", "remove", "--force", wt]);
    fs.rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    safeGit(repo, ["worktree", "prune"]);
  }
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  // A retry of the same job finds its branch still there: reuse it, never
  // delete it, as long as no worktree has it checked out.
  const branchExists = safeGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
  const checkedOut = branchExists && safeGit(repo, ["worktree", "list", "--porcelain"]).stdout
    .split("\n").some((l) => l === `branch refs/heads/${branch}`);
  const r = branchExists && !checkedOut
    ? safeGit(repo, ["worktree", "add", wt, branch])
    : safeGit(repo, ["worktree", "add", "-b", branch, wt, "HEAD"]);
  if (r.status !== 0) throw new Error(`could not create worktree: ${(r.stderr || r.stdout || "").trim()}`);
}

export function excludeDoneFiles(dir) {
  const r = safeGit(dir, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.status !== 0) return;
  const f = path.resolve(dir, r.stdout.trim());
  let txt = ""; try { txt = fs.readFileSync(f, "utf8"); } catch {}
  if (!txt.split("\n").includes(".constance/")) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, (txt && !txt.endsWith("\n") ? "\n" : "") + ".constance/\n"); }
}

// A copy that failed on its own — failing tests, a guard violation or a crash
// (shouldAutoRetry decides, retrySpec builds the redo) — is retried once on a
// fresh copy of the same agent before Constance's review ever sees the
// failure: the original is marked sent back (the run failed; she didn't
// reject it), its worktree and branch dropped unmerged, and the redo goes out
// linked with --again and flagged autoRetry so it is never retried itself. A
// refusal (the agent is busy, the second-try rule, a file conflict) puts the
// job back to finished for the normal review.
export function autoRetry(j) {
  try {
    if (!j.copy || j.autoRetry || j.handedFrom) return;
    const fresh = store.read().jobs.find((k) => k.id === j.id);
    if (!fresh || fresh.status !== "finished" || fresh.autoRetried || !shouldAutoRetry(fresh, store.read().jobs)) return;
    const spec = retrySpec(fresh, { errorOutput: fresh.log ? tailFile(fresh.log) : "" });
    store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "sent back"; x.reviewNote = "auto-retry: the run failed on its own"; x.reviewedAt = Date.now(); x.autoRetried = true; } });
    let r;
    try { r = handOut({ agent: spec.agent, task: spec.task, files: spec.files, againOf: spec.again }); }
    catch (e) {
      store.update((s) => { const x = s.jobs.find((k) => k.id === j.id); if (x) { x.status = "finished"; delete x.autoRetried; delete x.reviewNote; delete x.reviewedAt; } });
      store.log({ kind: "note", job: j.id, agent: j.agent, text: `auto-retry for job ${j.id} refused, it goes to review instead: ${e.message}` });
      return;
    }
    store.update((s) => {
      const x = s.jobs.find((k) => k.id === r.job.id); if (x) x.autoRetry = true;
      const y = s.jobs.find((k) => k.id === j.id); if (y) y.retryJob = r.job.id;
    });
    try { cleanupRejected(fresh); } catch {}
    store.log({ kind: "retry", job: j.id, agent: j.agent, worker: j.worker, text: `failed on its own; retried as job ${r.job.id}${r.held ? " (held until the machine has room)" : ""}.` });
  } catch (e) {
    store.log({ kind: "note", job: j.id, agent: j.agent, text: `auto-retry skipped for job ${j.id}: ${e.message}` });
  }
}

// Queued tasks never wait for a review: after every sweep (and on status and
// the driver's heartbeat) a ready task goes straight to handOut while its
// agent has room — a task that names its agent needs that agent's free slot,
// an agent-less one goes to the first copy agent with a free copy slot.
// autoNext still hands the next task to the agent whose job was just
// accepted. A refused handoff is retried on the next sweep but logged only
// once per process; a task scanTasks holds back reports its waitReason once,
// only when it changes.
const fillMissed = new Set();
const fillWaitPrev = new Map();
export function fillSlots() {
  try {
    const s = store.read(), g = s.goal;
    if (!g || g.status !== "running") return;
    const dir = g.dir;
    expireStale(dir, g.id);
    const busyFiles = s.jobs.filter((j) => ["held", "waiting", "running"].includes(j.status)).flatMap((j) => j.files || []);
    // Free slots per agent: a copy agent gets its copyLimit minus the copies
    // it already holds; scanTasks consumes them as tasks are picked.
    const agents = {};
    let slots = 0;
    for (const agent of Object.keys(PUBLISHED_MAX)) {
      const free = Math.max(0, limitOf(agent) - copySlotsEverywhere(s, agent, dir).length);
      agents[agent] = free;
      slots += free;
    }
    if (!slots) return;
    // A task pinned to a non-copy agent keeps its slot too (its jobs hold no
    // copy number, so copySlots is always empty for it), or the scan would
    // call it unavailable and it would never go out.
    for (const t of pendingTasks(dir, store.dir, g.id)) {
      if (t.agent && !Object.hasOwn(agents, t.agent)) agents[t.agent] = Math.max(1, limitOf(t.agent) - copySlotsEverywhere(s, t.agent, dir).length);
    }
    let handed = 0;
    // Agent-less picks go only to copy agents judge() clears — the same check
    // autoNext uses: a slot-free but unavailable agent (a limit at the wall, a
    // stale reading, devinPick off) must not keep winning the pick while a
    // lesser agent sits idle. Pinned tasks keep their pin: their slot stays in
    // `agents` and handOut still has the final say on whether it can launch.
    const ok = new Set(judged(freshData()).filter((a) => a.available).map((a) => a.id));
    const scan = scanTasks(dir, { busyFiles, limit: slots, goal: g.id, agents, copyAgents: Object.keys(PUBLISHED_MAX).filter((a) => agents[a] > 0 && ok.has(a)) }, store.dir);
    for (const n of waitNotes(scan.tasks, fillWaitPrev)) store.log({ kind: "note", text: `Ready queue: "${String(n.task).slice(0, 80)}" stays queued — ${n.reason}` });
    for (const t of scan.ready) {
      try {
        const r = handOut({ agent: t.agent, task: t.task, files: t.files || [], items: parseItemArg(t.items || []), title: t.title || "" });
        handed++;
        finishTask(dir, t.id, r.job.id, store.dir);
        markRefillTaken(dir, t.id, r.job.id);
        store.log({ kind: "note", text: `Ready queue: "${t.task.slice(0, 80)}" went to ${t.agent} automatically as job ${r.job.id} (a copy slot was free).` });
      } catch (e) {
        if (!fillMissed.has(t.id)) { fillMissed.add(t.id); store.log({ kind: "note", text: `Ready queue: "${t.task.slice(0, 80)}" stays queued — ${e.message}` }); }
      }
    }
    refillQueue(dir, { freeSlots: slots - handed, busyFiles, goal: g.id });
  } catch {}
}

// ---------------------------------------------------------------- backlog refill
// When the ready queue runs dry while copy slots sit free, refill() pulls open
// backlog items (test/docs/task/bug kinds only) into it so autoNext always has
// work for a freed agent. Queue tasks carry no extra fields, so each refill
// remembers its backlog item in refills.json; the take is marked with the job
// id when the task is actually handed out (markRefillTaken, called wherever a
// queued task starts).
const refillsFile = () => path.join(store.dir, "refills.json");
const REFILL_LOW = 15;
function readRefills() { try { return JSON.parse(fs.readFileSync(refillsFile(), "utf8")) || {}; } catch { return {}; } }
function writeRefills(d) { try { writeAtomic(refillsFile(), JSON.stringify(d, null, 2) + "\n"); } catch {} }
function rememberRefill(dir, taskId, backlogId) {
  const d = readRefills(); (d[dir] ||= {})[taskId] = backlogId; writeRefills(d);
}
// The refills still waiting in this goal's queue. An entry whose task is no
// longer pending for the goal (it expired with an older goal) is dropped, so
// its backlog item can be refilled again instead of counting as queued forever.
function liveRefills(dir, goal) {
  const d = readRefills(), m = d[dir];
  if (!m) return {};
  const live = new Set(pendingTasks(dir, store.dir, goal).map((t) => String(t.id)));
  let changed = false;
  for (const k of Object.keys(m)) if (!live.has(String(k))) { delete m[k]; changed = true; }
  if (changed) { if (!Object.keys(m).length) delete d[dir]; writeRefills(d); }
  return m;
}
// Pending tasks an older goal left in this project's queue are retired, once,
// with a log line: they never go to the running goal.
export function expireStale(dir, goal) {
  try {
    const gone = expireTasks(dir, goal, store.dir);
    if (gone.length) store.log({ kind: "note", text: `Ready queue: ${gone.length} task${gone.length === 1 ? "" : "s"} left from an earlier goal expired (${gone.map((t) => `"${t.task.slice(0, 40)}"`).join(", ")}); they are not handed to this goal.` });
  } catch {}
}
export function markRefillTaken(dir, taskId, jobId) {
  const d = readRefills(), m = d[dir];
  if (!m || !(taskId in m)) return;
  const backlogId = m[taskId];
  delete m[taskId]; if (!Object.keys(m).length) delete d[dir];
  writeRefills(d);
  try { if (markTaken(dir, backlogId, jobId)) store.log({ kind: "note", text: `Backlog #${backlogId} is job ${jobId}'s now.` }); } catch {}
}
// Queue length below REFILL_LOW with freeSlots to spare: add refill tasks,
// skipping backlog items already queued (they aren't marked taken until they
// start, so the map is what keeps a later sweep from queueing them twice).
export function refillQueue(dir, { freeSlots, busyFiles, goal }) {
  try {
    const queueLen = queueView(dir, store.dir, goal).length;
    if (queueLen >= REFILL_LOW || freeSlots <= 0) return;
    const queued = new Set(Object.values(liveRefills(dir, goal)));
    const want = Math.min(freeSlots, REFILL_LOW - queueLen);
    const r = refill(dir, { queueLen, freeSlots: want, low: REFILL_LOW, backlog: openBacklog(dir).filter((it) => !queued.has(it.id)), busyFiles });
    for (const t of r.tasks) {
      const item = addTask(dir, { task: t.task, files: t.files || [], goal }, store.dir);
      rememberRefill(dir, item.id, t.backlogId);
    }
    if (r.tasks.length) store.log({ kind: "note", text: `Ready queue refilled from the backlog: ${r.tasks.length} task${r.tasks.length === 1 ? "" : "s"} queued.` });
  } catch {}
}

// Copy slots across every Constance instance (A/B/C share one plugin but keep
// separate state dirs). This store's jobs come from copySlots; each sibling
// instance's jobs.json is read read-only — a missing dir is skipped, never
// created — and a job counts under the same rule copySlots applies (same
// agent, same repo dir, a copy number, and a live session or parked 'held').
// Sibling rows are raw jobs.json entries, so holdsSession is re-checked here.
function siblingStateDirs() {
  let base;
  try { base = stateDir(); } catch { return []; }
  return INSTANCES.map((id) => instStateDir(id, base)).filter((d) => d !== store.dir);
}
export function copySlotsEverywhere(s, agent, dir) {
  const own = copySlots(s, agent, dir);
  const extra = [];
  for (const sd of siblingStateDirs()) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(sd, "jobs.json"), "utf8")); } catch { continue; }
    for (const j of Array.isArray(d?.jobs) ? d.jobs : []) {
      if (j && typeof j === "object" && j.agent === agent && j.dir === dir && j.copy && (holdsSession(j) || j.status === "held")) extra.push(j);
    }
  }
  return own.concat(extra);
}
// True when at least one sibling instance has a state dir on disk — only then
// can another Constance be mid-decision, so only then is the pool lock taken
// (and the shared dir created). A single instance keeps the old behavior
// exactly: no lock file, no shared dir.
function poolLockNeeded() {
  return siblingStateDirs().some((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}
// The count-and-launch decision for copy slots runs inside the pool's lock
// file (the same one constance-pool locks on, in the instances' shared dir),
// so two instances can't both take the last slot.
function withPoolLock(fn) {
  const shared = sharedDir(stateDir());
  try { fs.mkdirSync(shared, { recursive: true }); } catch {}
  return withLock(path.join(shared, `${POOL_FILE}.lock`), fn);
}

export function claimCopy(s, agent, dir, limit, prefer = 0) {
  const used = new Set(copySlotsEverywhere(s, agent, dir).map((j) => j.copy));
  if (prefer > 0 && prefer <= limit && !used.has(prefer)) return prefer;
  for (let i = 1; i <= limit; i++) if (!used.has(i)) return i;
  return 0;
}
// Room for one more started copy of this agent: copies already launched (still
// running) and when the newest one started feed the ramp check.
export function copyRoom(s, agent, machine) {
  const started = s.jobs.filter((j) => j.agent === agent && j.copy && j.startedAt);
  const running = started.filter((j) => j.status === "running" || j.status === "waiting").length;
  const lastStartAt = Math.max(0, ...started.map((j) => j.startedAt));
  return roomForCopy(machine, { running, lastStartAt });
}

// The actual handoff, shared by `delegate` and the queue's auto-next: checks the
// agent is still available, enforces strike caps and file conflicts, builds the
// prompt (project rules + guardrails), snapshots the world, and launches. Agents
// with copyLimit > 1 (Devin, up to 20, lowered by settings constanceMaxCopies)
// get an editing job in their own git worktree on their own branch, tracked as a
// numbered worker; it merges into the repo only after review accepts it. Copies
// ramp up: when the machine has no room yet (constance-ramp.mjs), the job is
// held — its files and number stay reserved — and releaseHeld() starts it later.
// Throws with a human reason on any refusal; returns { job, who, verdict, practice, held }.
export function handOut({ agent, task, files = [], preferCopy = 0, items = [], title = "", againOf = null, routing = null, model = "" }) {
  if (!routing) routing = routeFor(agent, files);
  const g = store.read().goal;
  if (!g || g.status !== "running") throw new Error("No goal is running (stopped or paused), so nothing is handed out.");
  if (!agent || !task) throw new Error("delegate needs --agent ID and --task TEXT");
  // First run: no real job launches until the owner confirmed the setup card
  // (brain, plan, sandbox). Practice handoffs launch nothing, so they pass.
  if (!practiceMode()) { const gate = mayLaunchReal(readSettings()); if (!gate.ok) throw new Error(gate.why); }
  const banned = files.filter(isProtectedPath);
  if (banned.length) throw new Error(`Only Constance writes ${banned.join(", ")}: no worker may be given .git/ or .constance/ files.`);
  // Second-try rule: work sent back twice is never resent as it was; it is split
  // into smaller jobs (fewer files each) or she does it herself.
  const twice = secondTry(store.read().jobs, { files, againOf });
  if (twice) throw new Error(twice.reason);
  const verdict = judged(freshData()).find((a) => a.id === agent);
  if (!verdict?.available) throw new Error(`${agent} is not available: ${verdict ? verdict.reason : "unknown agent"}. Run \`agents\` and pick another, or do it yourself.`);
  const dir = g.dir;
  // The cached repo brief (layout, test loop, rules, never-touch list) rides at
  // the top of every worker prompt; briefFor rebuilds it only when the tree
  // moved a lot or the cache is a week old.
  let brief = "";
  try { brief = briefFor(dir, { cacheDir: path.join(store.dir, "briefs") }); } catch {}
  // Guardrail strikes shrink what this agent may touch: after a violation it gets
  // smaller tasks only, enforced here rather than left to her judgment.
  let recentJobs = [];
  try { recentJobs = readScorecard(store.dir).agents?.[agent]?.recent || []; } catch {}
  const strikes = effectiveStrikes(store.read().guards?.[agent], recentJobs);
  const cap = fileCap(strikes);
  if (files.length > cap) throw new Error(`${agent} broke a guardrail before, so it gets smaller tasks: at most ${cap} file${cap === 1 ? "" : "s"} per job (it asked for ${files.length}). Split the work or pick another agent.`);
  const practice = practiceMode();
  const account = verdict.accountId ? { id: verdict.accountId, label: verdict.account } : null;
  // Per-project rules are read fresh for every handoff; guardrails go to every
  // delegated agent (they are all fast/free models).
  let extra = rulesBlock(readProjectRules(dir)) + "\n" + guardrailBlock(files);
  // Item 4: the project's CLI help dump is the installed truth for flags; the
  // worker gets its own CLI's sections. Any failure only skips the block.
  try {
    const notes = flagNotesFor(agent, readCliHelp(dir));
    if (notes) extra += `\n\nYour CLI's flags (from .constance/cli-help.txt, the installed truth):\n${notes}`;
  } catch {}
  const limit = limitOf(agent);
  const machine = readMachine();
  const copyJob = limit > 1 && files.length > 0 && !practice;
  const decide = () => store.update((s) => {
    const busy = conflicts(s.jobs, dir, files);
    if (busy.length) return { busy };
    const useCopy = copyJob;
    let copy = 0, worker = "", room = { ok: true, reason: "" };
    if (useCopy) {
      const slots = copySlotsEverywhere(s, agent, dir);
      if (slots.length >= limit) return { cap: limit };
      copy = claimCopy(s, agent, dir, limit, preferCopy);
      if (!copy) return { cap: limit };
      worker = `${verdict.name} ${copy}`;
      // Older held copies go first: a new one never jumps the line.
      room = s.jobs.some((j) => j.agent === agent && j.status === "held") ? { ok: false, reason: "earlier copies are still held" } : copyRoom(s, agent, machine);
    } else if (!files.length && !practice) {
      // A read-only job (no files, no copy) still waits for memory room.
      room = memoryAllows(machine);
    }
    const id = mintJobId(s);
    const j = { id, goal: g.id, agent, account, repo: dir, dir, files, task, status: practice ? "finished" : room.ok ? "waiting" : "held", createdAt: Date.now(), doneInTmp: true };
    if (items.length) j.items = items;
    if (title) j.title = String(title).trim().slice(0, 80);
    if (model) j.model = String(model).trim();
    if (Number.isFinite(againOf) && againOf > 0) j.againOf = againOf;
    if (useCopy) { j.copy = copy; j.worker = worker; j.worktree = wtFor(id); j.branch = brFor(id); }
    if (!room.ok) j.heldReason = room.reason;
    // Claimed now, so a second handOut racing this one sees the start and ramps.
    if (useCopy && room.ok) j.startedAt = Date.now();
    if (practice) { j.finishedAt = Date.now(); j.summary = "(practice run: the prompt is in the log, nothing was launched)"; }
    // Practice shows the same prompt a real copy would get: its worktree for the
    // pwd check and the done file. Only the would-be path is recorded
    // (practiceWorktree), so nothing is created, merged or cleaned up for it.
    const asCopy = limit > 1 && files.length > 0;
    if (asCopy && practice) { j.practiceWorktree = wtFor(id); j.practiceBranch = brFor(id); }
    const wt = j.worktree || j.practiceWorktree, br = j.branch || j.practiceBranch;
    // Copies share the repo's one stash, so their prompts forbid it. And a job
    // that works in the project folder itself can't write its done file there
    // (inside the sandbox its temp folder is /tmp, which is where the prompt
    // must point — a done file in the project would reload the owner's shell).
    const promptExtra = extra;
    const built = asCopy
      ? handoffPrompt({ id, dir, task, files, account, worktree: wt, branch: br, mainDir: dir }, promptExtra)
      : handoffPrompt(j, promptExtra);
    const body = built.split(doneFile(asCopy ? wt : dir, id)).join(doneFile("/tmp", id));
    j.prompt = brief ? `Repo brief:\n${brief}\n\n${body}` : body;
    // Plan-aware routing advice (routeFor, on every handoff path): why the job went where it
    // did. Advice, never a decision — it rides on the job for the panel.
    if (routing) { if (routing.route) j.route = routing.route; j.routeWhy = routing.why; if (routing.kind) j.routeKind = routing.kind; }
    s.jobs.push(j);
    return j;
  });
  // The copy count spans every instance's jobs.json, so the whole
  // count-and-launch decision runs under the pool lock whenever a sibling
  // instance exists — two instances can't both take the last slot. With no
  // siblings (or a non-copy job) it runs exactly as before, unlocked.
  let job;
  try {
    job = copyJob && poolLockNeeded() ? withPoolLock(decide) : decide();
  } catch (e) {
    if (/still running/.test(e.message)) throw new Error("another Constance instance is handing out a copy right now; try again in a moment");
    throw e;
  }
  if (job.busy) throw new Error(`Those files overlap job ${job.busy.map((b) => `${b.id} (${b.agent}: ${b.files.join(", ")})`).join("; ")}. Wait for it, or split the work differently.`);
  if (job.cap) throw new Error(`${agent} already has ${job.cap} copies running or held (the limit is ${job.cap}). Wait for one to be reviewed, or hand the task to another agent.`);
  const who = (job.worker || verdict.name) + (verdict.account ? ` (${verdict.account})` : "");
  if (practice) {
    store.log({ kind: "practice", job: job.id, agent, account: verdict.account, reason: verdict.reason, files, text: task, prompt: job.prompt, ...(job.practiceWorktree ? { worktree: job.practiceWorktree, branch: job.practiceBranch } : {}) });
    return { job, who, verdict, practice: true };
  }
  if (job.status === "held") {
    store.log({ kind: "held", job: job.id, agent, worker: job.worker, account: verdict.account, files, text: `${task} — held: ${job.heldReason}` });
    return { job, who, verdict, practice: false, held: true };
  }
  launchJob(job, verdict.account);
  return { job, who, verdict, practice: false };
}

// `agy models` text rebuilt from the collector's cached live list
// (live-models.json keeps the parsed "id<TAB>name" pairs checkModel parses).
// "" when nothing is cached — an empty list can never vouch for a model, and
// launchJob never runs `agy models` itself (no CLI, no network, no keyring).
function agyModelsText() {
  try {
    const ms = JSON.parse(fs.readFileSync(path.join(STATE, "live-models.json"), "utf8"))?.antigravity?.models;
    if (!Array.isArray(ms)) return "";
    return ms.filter((m) => m && m.id).map((m) => `${m.id}\t${m.name || m.id}`).join("\n");
  } catch { return ""; }
}

// Devin's launch pick goes through pickDevinModelProbed() before a model
// change is trusted: the probe is async, while handOut()/launchJob()/
// releaseHeld() are synchronous, so the probed pick runs in a short-lived
// node child (the same spawnSync bridge collect.mjs uses for its own scripts).
// The child only ever runs when the catalog pick would switch away from the
// last model a Devin job finished or was accepted on; same model, no known
// good model, or Devin off returns the plain verdict without a child.
const DEVIN_MODEL_URL = new URL("./devin-model.mjs", import.meta.url).href;
const DEVIN_PICK_CHILD = `
const input = JSON.parse(process.argv[1] || "{}");
const { pickDevinModelProbed } = await import(${JSON.stringify(DEVIN_MODEL_URL)});
let probe;
const mod = process.env.CONSTANCE_DEVIN_MODEL_PROBE || "";
if (mod) {
  const m = await import(mod);
  probe = m && (m.default ?? m.probe);
  if (typeof probe !== "function") throw new Error("probe module has no function export");
}
const out = await pickDevinModelProbed({ ...input, ...(probe ? { probe } : {}) });
process.stdout.write(JSON.stringify(out));
`;

// Test hook: _setDevinModelProbe points the child at a module whose default
// (or named `probe`) export is the probe function. Passing "" restores the
// real `devin` probe inside pickDevinModelProbed.
let devinProbeModule = "";
export function _setDevinModelProbe(m) { devinProbeModule = typeof m === "string" ? m : ""; }

// The same inputs devinPickNow() gives pickDevinModel(), plus the last model
// Devin finished or was accepted on (constance-modelprobe.lastWorkingModel).
// `overrides` is for tests: every field is optional and only replaces its
// default, so the production call passes nothing.
function devinPickInputs(overrides = {}) {
  try {
    const cat = overrides.catalog !== undefined ? overrides.catalog : loadCatalog();
    let liveModels = overrides.liveModels !== undefined ? overrides.liveModels : null;
    if (liveModels == null) {
      try {
        const ms = JSON.parse(fs.readFileSync(path.join(STATE, "live-models.json"), "utf8"))?.devin?.models;
        if (Array.isArray(ms)) liveModels = ms.filter((m) => m && m.id).map((m) => ({ id: m.id, name: m.name ?? m.id }));
      } catch {}
    }
    if (!liveModels || (Array.isArray(liveModels) && !liveModels.length) || (typeof liveModels === "string" && !liveModels.trim())) return null;
    const d = overrides.data !== undefined ? overrides.data : readData();
    const da = agentOf(d, "devin");
    const limitsReadable = overrides.limitsReadable !== undefined
      ? overrides.limitsReadable === true
      : !!(da && Array.isArray(da.limits) && da.limits.length && !da.cantRead && !da.unsure);
    return {
      catalog: cat && !cat.error ? cat : null,
      liveModels,
      now: overrides.now !== undefined ? overrides.now : Date.now(),
      settings: overrides.settings !== undefined ? overrides.settings : readSettings(),
      limitsReadable,
      lastWorking: overrides.lastWorking !== undefined ? overrides.lastWorking : lastWorkingModel(readJobLog(store.dir).records, "devin"),
      liveFree: overrides.liveFree !== undefined ? overrides.liveFree : readLiveFree(STATE, "devin"),
    };
  } catch { return null; }
}

function devinProbeChild(inputs, overrides = {}) {
  const mod = typeof overrides.probeModule === "string" && overrides.probeModule ? overrides.probeModule : devinProbeModule;
  const env = { ...ENV };
  if (overrides.probeEnv && typeof overrides.probeEnv === "object") Object.assign(env, overrides.probeEnv);
  if (mod) env.CONSTANCE_DEVIN_MODEL_PROBE = mod; else delete env.CONSTANCE_DEVIN_MODEL_PROBE;
  let r;
  try {
    r = spawnSync(process.execPath, ["--input-type=module", "-e", DEVIN_PICK_CHILD, JSON.stringify(inputs)], {
      env, encoding: "utf8", timeout: 90000, maxBuffer: 1024 * 1024,
    });
  } catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  if (r.error) return { error: r.error.message || String(r.error) };
  const tail = String(r.stderr || "").trim().slice(0, 200);
  if (r.status !== 0) return { error: `probe helper exited ${r.status}${tail ? `: ${tail}` : ""}` };
  try {
    const v = JSON.parse(String(r.stdout || ""));
    if (v && typeof v === "object" && !Array.isArray(v)) return { verdict: v };
  } catch {}
  return { error: `probe helper gave no verdict${tail ? `: ${tail}` : ""}` };
}

// devinPickNow()'s synchronous twin for launches. A model change is proven by
// pickDevinModelProbed() in the child; a probe/bridge failure keeps the last
// working model and carries the same plain "stayed on ..." reason chooseModel
// would have returned, so jobLaunchOpts can log it.
export function devinPickProbedNow(overrides = {}) {
  const inputs = devinPickInputs(overrides);
  if (!inputs) return undefined;
  const verdict = pickDevinModel(inputs);
  if (!verdict.on || !verdict.model) return verdict;
  const current = typeof inputs.lastWorking === "string" && inputs.lastWorking.trim() ? inputs.lastWorking.trim() : null;
  if (!current || current === verdict.model) return verdict;
  const child = devinProbeChild(inputs, overrides);
  if (child.verdict) return child.verdict;
  return { ...verdict, model: current, reason: `stayed on ${current}: ${verdict.model} failed a test (${child.error || "probe error"})` };
}

// The options object launchCommand() gets for one job. Antigravity is the only
// worker whose headless args take options today (bin/agy-headless.mjs
// buildArgs): effort comes from the owner's constanceWorkerEffort setting and
// only a real EFFORTS value is passed — anything else or unset launches with
// agy's own default, never a guess. A job's model is passed only when the
// agent's live list proves it through checkModel; an unproven model throws,
// so the job is refused with a clear reason instead of launched into agy's
// exit-1 unknown-model path. Every other agent gets {} — unchanged launches.
// Devin: the probed pickDevinModel verdict (devinPickProbedNow) decides the
// model. No cached live list means nothing to check, so today's free-model pin
// stays ({}). An open free window pins its confirmed id — but only after the
// model probe passes when it would switch away from the last working model; a
// failed probe keeps that working model and its reason is logged as a note. On:
// true with no model means the owner allowed plan quota and Devin runs its own
// default (model null drops --model). Anything else (window ended, no opt-in)
// refuses the launch with why.
// The job log's model: the job's own (routed/explicit) model, else the one
// jobLaunchOpts picked (Devin's free-window pin), else null = unknown.
export function recordModel(job, lopts) {
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return pick(job?.model) ?? pick(lopts?.model);
}

export function jobLaunchOpts(job, pick = devinPickProbedNow) {
  if (job?.agent === "devin") {
    const p = pick();
    if (p === undefined) return {};
    if (p && p.on === true) {
      if (typeof p.reason === "string" && p.reason) {
        try { store.log({ kind: "note", job: job?.id, agent: "devin", worker: job?.worker, text: p.reason }); } catch {}
      }
      return { model: typeof p.model === "string" && p.model ? p.model : null };
    }
    throw new Error(`Devin has no free model right now (${(p && p.why) || "unknown"}); not launched`);
  }
  if (job?.agent !== "antigravity") return {};
  const opts = {};
  const effort = String(readSettings().constanceWorkerEffort ?? "").trim().toLowerCase();
  if (EFFORTS.includes(effort)) opts.effort = effort;
  const want = typeof job.model === "string" ? job.model.trim() : "";
  if (want) {
    const chk = checkModel(want, agyModelsText());
    if (!chk.ok) throw new Error(`model "${want}" is not in agy's live model list (${chk.why}); not launched`);
    opts.model = chk.id;
  }
  return opts;
}

// Test-only hook: _setPrepareLogin swaps the host keyring lookup
// (constance-keyring-login.mjs prepareLogin) for a fake; calling it with no
// function restores the real one.
let prepareLoginImpl = keyringPrepareLogin;
export function _setPrepareLogin(fn) { prepareLoginImpl = typeof fn === "function" ? fn : keyringPrepareLogin; }

// Starts a reserved job (status "waiting"): worktree for a copy, done-file setup,
// guard snapshot, then the sandboxed agent. Throws (and marks the job stopped)
// when it can't launch.
export function launchJob(job, accountLabel = job.account?.label || "") {
  const agent = job.agent, dir = job.dir, files = job.files || [];
  // No project folder, no launch: checked before a worktree or anything else.
  const noDir = projectDirProblem(dir, ENV);
  if (noDir) {
    store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); if (j) { j.status = "stopped"; j.summary = `(not launched: ${noDir})`; } });
    store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${noDir}` });
    throw new Error(`refusing to launch a worker: ${noDir}`);
  }
  // A job's launch options are proven before anything is created: an
  // Antigravity model the live list can't vouch for stops the job here, with
  // no worktree, tmp folder or guard snapshot left behind.
  let lopts = {};
  try { lopts = jobLaunchOpts(job); }
  catch (e) {
    store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); if (j) { j.status = "stopped"; j.summary = `(not launched: ${e.message})`; } });
    store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${e.message}` });
    throw e;
  }
  // A copy job works in its own worktree but still shares the project's repo
  // with every instance, so before the worktree is created the repo is
  // checked for another LIVE instance's claim. repoHolder is read-only: the
  // goal's own claim belongs to this instance, so a copy job never takes it —
  // it is refused only when a sibling holds it. A folder that is no git repo
  // has no repo key and nothing to check.
  if (job.worktree && poolLockNeeded()) {
    let held = null;
    try { held = repoHolder(dir, sharedDir(stateDir())); } catch {}
    if (held && held.instance !== (instId || "A")) {
      const why = `repo is claimed by instance ${held.instance}`;
      store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); if (j) { j.status = "stopped"; j.summary = `(not launched: ${why})`; } });
      store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${why}` });
      throw new Error(why);
    }
  }
  // A copy job gets its worktree before anything else: no worktree, no launch.
  if (job.worktree) {
    try { createJobWorktree(dir, job); }
    catch (e) {
      store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); j.status = "stopped"; j.summary = `(no worktree: ${e.message})`; });
      store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${e.message}` });
      throw new Error(`${agent} copy couldn't get its worktree: ${e.message}`);
    }
  }
  // A project-folder job (no worktree of its own) runs inside the repo every
  // instance shares, so before it launches the repo is claimed for this
  // instance (claimRepo in constance-instances): a live sibling's claim
  // refuses the launch. The claim rides the same pool lock the copy decision
  // uses. Copy jobs are untouched, and with no sibling state dir there is no
  // shared dir and no lock — a lone instance behaves exactly as before. A
  // folder that is no git repo has no repo key, so there is nothing to claim.
  if (!job.worktree && poolLockNeeded()) {
    const shared = sharedDir(stateDir());
    let why = "";
    try {
      withPoolLock(() => {
        try { claimRepo(instId || "A", dir, shared); }
        catch (e) {
          if (/not a git repository|could not resolve/.test(e.message)) return;
          const who = /claimed by Constance (\w+)/.exec(e.message)?.[1];
          why = who ? `repo is claimed by instance ${who}` : e.message;
          throw e;
        }
      });
    } catch {
      why ||= "another Constance instance is busy right now; try again in a moment";
    }
    if (why) {
      store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); if (j) { j.status = "stopped"; j.summary = `(not launched: ${why})`; } });
      store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${why}` });
      throw new Error(why);
    }
  }
  const rd = runDir(job);
  excludeDoneFiles(rd);
  // Snapshot the world before the run: the post-run guard checks the diff and
  // these lists against it.
  const before = guardSnapshot(ENV, rd);
  store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); j.guardBefore = before; });
  const logPath = path.join(store.dir, `job-${job.id}.log`);
  const fd = fs.openSync(logPath, "w");
  // A non-seated account's login lives in its own home: pin the CLI to it, and
  // that home is the agent's own, so it is writable inside the sandbox too.
  const acctEnv = accountEnv(agent, job.account?.id);
  // How much of the worker sandbox this job gets (settings.json
  // constanceSandboxLevels, constance-levels.mjs): copies always run strict —
  // their worktree is a fresh branch, never a relaxed host run — and a
  // project-folder job asks resolveLevel for its agent and folder. Any failure
  // to read the level falls back to strict: never to the host.
  let lvl;
  if (job.worktree) {
    lvl = { level: "strict", extraRead: [], network: false, banner: false, why: "copies always run in the standard sandbox" };
  } else {
    try { lvl = resolveLevel(readSettings(), agent, rd, Date.now(), { home: ENV.HOME, project: rd }); }
    catch (e) { lvl = { level: "strict", extraRead: [], network: false, banner: false, why: `sandbox level unreadable: ${e.message}` }; }
  }
  // Prompts are off, so the agent only ever runs inside the sandbox: write access
  // to this worktree (or project), its own config/login folders and a fresh temp
  // folder. If it can't be sandboxed, nothing launches.
  let box;
  // A prepared keyring login (constance-keyring-login.mjs) is host-side only:
  // its cleanup wipes any secret file it wrote when the child exits, and on the
  // not-launched path below.
  let login = null, loginCleanup = null;
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `constance-job-${job.id}-`));
    store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); j.tmp = tmp; });
    // The done file goes in a copy's worktree, or in the job's own sandbox tmp
    // for a project-folder job (inside the sandbox that tmp is /tmp, which is
    // what the prompt tells the agent): never inside the project itself.
    const doneDir = job.doneInTmp || !job.worktree ? tmp : rd;
    fs.mkdirSync(path.join(doneDir, ".constance"), { recursive: true });
    try { fs.rmSync(doneFile(doneDir, job.id)); } catch {}
    // A project-folder job sees the project's .constance/ (her handoff.md,
    // backlog and rules) read-only: only the controller writes there. A copy's
    // .constance/ is its own worktree's, where its done file goes.
    const readOnly = [];
    if (!job.worktree) {
      const cdir = path.join(rd, ".constance");
      if (!fs.existsSync(cdir) && !insidePlugins(rd, ENV)) { try { fs.mkdirSync(cdir, { recursive: true }); excludeDoneFiles(rd); } catch {} }
      readOnly.push(cdir);
    }
    // Owner opted this agent into keyring-login handoff
    // (settings.json constanceKeyringLogin[agent] === true): read that one
    // secret on the host and hand it to the sandbox as env/file, replacing the
    // keyring bus proxy. Off — or a host-level run — changes nothing. The
    // secret never reaches the job record, logs, prompt or jobs.json: a failure
    // carries only the agent id and the lookup attribute names, and goes
    // through the same not-launched path as any other launch failure.
    if (lvl.level !== "host") {
      let settings = null;
      try { settings = readSettings(); } catch {}
      if (settings?.constanceKeyringLogin?.[agent] === true) {
        const prep = prepareLoginImpl({ agent, settings, jobTmp: tmp });
        if (!prep.ok) throw new Error(prep.reason);
        // prep.files are plain tmp paths (or { path, dest } entries); prep.dest
        // — e.g. antigravity's "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" —
        // becomes each entry's dest so the sandbox binds the login file where the
        // agent's own config looks for it (constance-sandbox loginParts takes both).
        login = {
          env: prep.env ?? {},
          files: (prep.files ?? []).map((f) => {
            if (typeof f === "string") return { path: f, dest: prep.dest ?? null };
            if (f && typeof f === "object" && !Array.isArray(f)) return { ...f, dest: f.dest ?? prep.dest ?? null };
            return f;
          }),
        };
        if (typeof prep.cleanup === "function") loginCleanup = prep.cleanup;
      }
    }
    if (lvl.level === "host") {
      // The owner relaxed this one agent+folder to no sandbox at all (a timed,
      // bannered level — constance-levels.mjs): the agent runs on the host with
      // the full session, and every such run is logged.
      // No sandbox means no /tmp mapping: the prompt's done-file path
      // (/tmp/.constance/done-N.json) would land in the real /tmp, where the
      // controller never looks. Point it at the job tmp and set TMPDIR to it,
      // so a host run reports exactly like a sandboxed one.
      const hostPrompt = job.prompt.split(doneFile("/tmp", job.id)).join(doneFile(doneDir, job.id));
      const hostArgv = launchCommand(agent, hostPrompt, lopts);
      if (!hostArgv) throw new Error(`${agent} has no launch command`);
      box = { cmd: hostArgv, env: { ...ENV, ...acctEnv, TMPDIR: tmp } };
      store.log({ kind: "host", job: job.id, agent, worker: job.worker, text: `Job ${job.id} ran on the host with no sandbox: ${lvl.why}` });
    } else if (lvl.level === "extended") {
      box = sandboxLaunch(launchCommand(agent, job.prompt, lopts), { agent, dir: rd, tmp, env: { ...ENV, ...acctEnv }, extraRw: Object.values(acctEnv), keyringAgents: login ? [] : keyringAgents(), readOnly, extraRead: lvl.extraRead, login });
    } else {
      box = sandboxLaunch(launchCommand(agent, job.prompt, lopts), { agent, dir: rd, tmp, env: { ...ENV, ...acctEnv }, extraRw: Object.values(acctEnv), keyringAgents: login ? [] : keyringAgents(), readOnly, login });
    }
  } catch (e) {
    if (loginCleanup) { try { loginCleanup(); } catch {} }
    fs.closeSync(fd);
    store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); j.status = "stopped"; j.summary = `(not launched: ${e.message})`; });
    store.log({ kind: "note", job: job.id, agent, worker: job.worker, text: `Job ${job.id} not launched: ${e.message}` });
    throw new Error(`${agent} can't run sandboxed, so it was not launched: ${e.message}`);
  }
  const [cmd, ...args] = box.cmd;
  const child = spawn(cmd, args, { cwd: rd, env: box.env, detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  if (loginCleanup) child.once("exit", () => { try { loginCleanup(); } catch {} });
  store.update((s) => { const j = s.jobs.find((x) => x.id === job.id); j.status = "running"; j.pid = child.pid; j.startedAt = Date.now(); j.log = logPath; j.sandboxLevel = lvl.level; j.levelWhy = lvl.why; });
  store.log({ kind: "handoff", job: job.id, agent, worker: job.worker, account: accountLabel, files, text: job.task });
  // The job log gets one record per launch (job-log.jsonl): the command with
  // the prompt masked, the sandbox level and the model (null = unknown, never
  // guessed). A failed write is a log line, never a launch failure.
  try {
    appendRecord(store.dir || stateDir(), jobRecord({ ...job, status: "running" }, { cmd: box.cmd, sandboxLevel: lvl.level, cwd: rd, model: recordModel(job, lopts) }));
  } catch (e) {
    store.log({ kind: "note", job: job.id, text: `job log not written: ${e.message}` });
  }
}

// Held copies start by themselves, oldest first and one at a time per agent, as
// soon as the machine has room (and the agent is still under its limits). Called
// from wait, jobs and the driver's heartbeat. Returns the jobs it started.
export function releaseHeld() {
  const g = store.read().goal;
  if (!g || g.status !== "running" || practiceMode()) return [];
  const agents = [...new Set(store.read().jobs.filter((j) => j.status === "held").map((j) => j.agent))];
  if (!agents.length) return [];
  let verdicts = null;
  const started = [];
  for (const agent of agents) {
    // Memory is read fresh before every start (finding 17).
    const machine = readMachine();
    verdicts ??= judged(readData());
    const v = verdicts.find((a) => a.id === agent);
    const pick = store.update((s) => {
      const j = s.jobs.filter((x) => x.agent === agent && x.status === "held").sort((a, b) => a.id - b.id)[0];
      if (!j) return null;
      const room = v?.available ? (j.copy ? copyRoom(s, agent, machine) : memoryAllows(machine)) : { ok: false, reason: v ? v.reason : "not available" };
      if (!room.ok) { j.heldReason = room.reason; return null; }
      j.status = "waiting"; j.startedAt = Date.now(); delete j.heldReason;
      return { ...j };
    });
    if (!pick) continue;
    try { launchJob(pick); started.push(pick); }
    catch (e) { store.log({ kind: "note", job: pick.id, agent, worker: pick.worker, text: `Held job ${pick.id} could not start: ${e.message}` }); }
  }
  return started;
}

// Which model a delegated job launches on (pure; the live list text is read
// lazily). explicit wins; else route.model when route.agent === agent. Only
// antigravity takes a model today, checked against `agy models` (checkModel):
// an unknown explicit name is an error, an unknown routed one is dropped with a
// note. Other agents keep their own default and get a note if a model was asked.
export function launchModelFor(agent, explicit, route, liveText = () => "") {
  const want = String(explicit || "").trim();
  const routed = !want && route && route.agent === agent && typeof route.model === "string" ? route.model.trim() : "";
  const name = want || routed;
  if (!name) return { model: "", note: "" };
  if (agent !== "antigravity") return { model: "", note: `model ${name} not applied: ${agent} launches on its own default` };
  let text = "";
  try { text = liveText() || ""; } catch {}
  const chk = checkModel(name, text);
  if (chk.ok) return { model: chk.id, note: routed ? `launched on routed model ${chk.id}` : "" };
  if (want) throw new Error(`model "${want}" is not in agy's live model list (${chk.why})`);
  return { model: "", note: `routed model ${name} not in agy's live list (${chk.why}), agy default used` };
}

// Live model names per agent from the collector's live-models.json (the file
// agyModelsText() reads): { <agent>: [names and ids] }. Any read or parse
// error gives {} plus a note, so routing says it could not prove a model live.
function liveModelLists() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(STATE, "live-models.json"), "utf8"));
    const live = {};
    for (const [a, v] of Object.entries(d && typeof d === "object" && !Array.isArray(d) ? d : {})) {
      const ms = Array.isArray(v?.models) ? v.models : [];
      live[a] = [...new Set(ms.flatMap((m) => [m?.name, m?.id]).filter((x) => typeof x === "string" && x.trim()))];
    }
    return { live, note: "" };
  } catch { return { live: {}, note: "live list unreadable" }; }
}

// Plan-aware routing advice (constance-planroute.routeJob) for every handoff
// path — delegate, the ready queue, auto-retries: recorded on the job so the
// panel can show why it went where it did. It is advice only — it never
// changes who gets the job — and a routing error must never block a handoff.
export const ROUTE_KINDS = ["routine", "hard"];
export function routeFor(agent, files = [], kind = "routine") {
  if (!ROUTE_KINDS.includes(kind)) kind = "routine";
  try {
    const d = readData(), brain = brainNow(), leadAgent = agentOf(d, brain.id);
    const catalog = loadCatalog();
    // The collector writes plan as a string label: build the object from planDetect + catalog.
    const leadPlan = planObjOf(leadAgent, catalog);
    // The collector names a limit by its title ("Claude/GPT Weekly"); the
    // catalog's models point at pool ids ("claude-gpt"). Map each title to the
    // lead's catalog pool (exact id, else the pool whose match regex fits the
    // title), else keep the title. Several windows of one pool stay separate
    // rows: routeJob rolls them up and needs every one under the line.
    const catPools = Array.isArray(catalog?.agents?.[brain.id]?.pools) ? catalog.agents[brain.id].pools : [];
    const poolOf = (title) => {
      const t = title.toLowerCase();
      for (const cp of catPools) if (typeof cp?.id === "string" && cp.id.toLowerCase() === t) return cp.id;
      for (const cp of catPools) {
        if (typeof cp?.id !== "string" || typeof cp?.match !== "string") continue;
        try { if (new RegExp(cp.match, "i").test(title)) return cp.id; } catch { /* bad regex: skip it */ }
      }
      return title;
    };
    const pools = (Array.isArray(leadAgent?.limits) ? leadAgent.limits : []).flatMap((l) => {
      const p = Number(l?.percent);
      if (!Number.isFinite(p)) return [];
      const title = typeof l.title === "string" && l.title.trim() ? l.title.trim() : "unknown";
      const e = { agent: brain.id, pool: title === "unknown" ? title : poolOf(title), title, used: p > 1 ? p / 100 : p, resetsAt: l.resetsAt ?? null };
      if (typeof l.window === "string" && l.window.trim()) e.window = l.window.trim();
      return [e];
    });
    const { live, note } = liveModelLists();
    const pick = routeJob({ kind, files }, {
      lead: { agent: brain.id, model: brainTop(d, brain)?.name || null, plan: leadPlan },
      pools,
      catalog,
      freeAgents: [{ agent, free: true, slotsFree: 1 }],
      live,
    }, Date.now());
    const suggested = typeof pick?.agent === "string" && pick.agent ? pick.agent : null;
    const why = `Went to ${agent}: ${pick?.why || ""}` + (suggested && suggested !== agent ? `; the lead picked ${agent} by hand` : "") + (note ? `; ${note}` : "");
    return { route: { agent: suggested, model: pick?.model ?? null, pool: pick?.pool ?? null, why: pick?.why || "" }, why, kind };
  } catch (e) {
    return { route: null, why: `unknown: ${e.message}`, kind };
  }
}

export function delegate() {
  const agent = arg("--agent"), task = arg("--task"), files = arg("--files").split(",").map((x) => x.trim()).filter(Boolean);
  const items = parseItemArg(arg("--item")), title = arg("--title"), againOf = Number(arg("--again")) || null;
  const kind = arg("--kind") || "routine";
  if (!ROUTE_KINDS.includes(kind)) fail(`--kind must be one of: ${ROUTE_KINDS.join(", ")} (got "${kind}").`);
  const routing = routeFor(agent, files, kind);
  // The model that launches: an explicit --model, else the routed one when the
  // route names this same agent. Only Antigravity launches with a picked model
  // today (jobLaunchOpts); a model its live list doesn't show is dropped here
  // with a note, so a stale route never refuses a handoff.
  let mp;
  try { mp = launchModelFor(agent, arg("--model"), routing?.route, agyModelsText); }
  catch (e) { fail(e.message); }
  if (mp.note && routing) routing.why = `${routing.why}; ${mp.note}`.slice(0, 400);
  let r;
  try { r = handOut({ agent, task, files, items, title, againOf, routing, model: mp.model }); }
  catch (e) { fail(e.message); }
  const { job, who, verdict } = r;
  // The scorecard sizes tasks: advice, printed when the job is bigger than this agent's record suggests.
  const row = scoreRows(readScorecard(store.dir)).find((x) => x.agent === agent), hint = sizeHint(row);
  if (files.length > hint.maxFiles) process.stdout.write(`Scorecard: ${agent} ${hint.note}, so jobs of up to ${hint.maxFiles} file${hint.maxFiles === 1 ? "" : "s"} suit it best (this one has ${files.length}).\n`);
  if (r.practice) {
    out(`Practice job ${job.id}: ${who} would take it (${verdict.reason}).${job.practiceWorktree ? ` A real run would work in its own worktree ${job.practiceWorktree} on ${job.practiceBranch}.` : ""} Nothing launched; the full prompt is in the log. Run \`wait\` to review it.`);
    return;
  }
  if (r.held) {
    out(`Job ${job.id} for ${who} is held: ${job.heldReason}. Its files are reserved and it starts by itself as soon as the machine has room; don't delegate it again. Run \`wait\`.`);
    return;
  }
  out(`Job ${job.id} handed to ${who} (${verdict.reason}). ${files.length ? `It may edit ${files.join(", ")}.` : "Read-only."}${job.worker ? ` ${job.worker} works in its own worktree on ${job.branch}.` : ""} It writes ${jobDoneFile(job)} when done; run \`wait\`.`);
}
