// constance-stuckrun.mjs — the stuck-job check and "Give it to Opus" handoff,
// split out of bin/constance.mjs (item 3 of the constance.mjs breakup). The
// check itself lives in constance-stuck.mjs and the Opus prompt/diff helpers in
// constance-takeover.mjs; this file holds the wiring that runs them against the
// job store: checkStuck() is called from the sweep, takeOver() is the "Give it
// to Opus" command's work, takeoverCmd() its CLI entry. Shared state and small
// helpers come from constance-ctx.mjs. sweep() itself stays in constance.mjs —
// takeoverCmd reaches it through bindStuckRunDeps(), the same pattern
// constance-statusview.mjs uses with bindStatusDeps().
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ENV, store, alive, cliOf, claudeOf, killGroup, readData, readSettings, practiceMode, boxProblem, runDir, jobDoneFile, fail, out } from "./constance-ctx.mjs";
import { limitsFor, assessJob, activitySignature, observe, dueForCheck, CHECK_GAP_MS } from "./constance-stuck.mjs";
import { OPUS, opusCommand, autoTakeoverOn, takeoverProblem, opusBlocked, lastLines, partialDiff, readTail, takeoverPrompt } from "./constance-takeover.mjs";
import { readScorecard, scoreRows } from "./constance-scorecard.mjs";
import { readMilk } from "./constance-milk.mjs";
import { sandboxLaunch } from "./constance-sandbox.mjs";
import { keepTokens } from "./constance-statusview.mjs";

// The pieces of this module that stayed in constance.mjs (the sweep the
// takeover command refreshes state with): bound once by constance.mjs at
// startup, same as bindStatusDeps().
let hooks = {};
export function bindStuckRunDeps(d) { hooks = d; }

// ---------------------------------------------------------------- stuck jobs and "Give it to Opus"
// Every sweep looks at running jobs (each one's files and log at most every 30 s,
// constance-stuck.mjs): limitsFor() turns the agent's own reviewed-job history into
// its slow/quiet limits (p90-based; Devin's quiet floor is 45 min) and assessJob()
// flags the card on quiet, slow or gone. The owner is told only when it looks real —
// quiet AND slow together, or the process gone without a done file — once per job;
// when the Milk Opus slider leans toward Opus (constance-takeover.mjs AUTO_FROM) it
// goes to Opus by itself.
// Tests shorten the windows with CONSTANCE_STUCK_IDLE_MS / CONSTANCE_STUCK_CHECK_MS.
const envMs = (name, dflt) => (process.env[name] !== undefined && Number.isFinite(Number(process.env[name])) ? Number(process.env[name]) : dflt);
export function checkStuck() {
  try {
    const running = store.read().jobs.filter((j) => j.status === "running");
    if (!running.length) return;
    const now = Date.now(), gap = envMs("CONSTANCE_STUCK_CHECK_MS", CHECK_GAP_MS), idleMs = envMs("CONSTANCE_STUCK_IDLE_MS", null);
    let card = null, rows = null;
    const limitsOfAgent = (agent) => {
      card ??= readScorecard(store.dir);
      rows ??= scoreRows(card);
      return limitsFor(agent, card, { avgMs: rows.find((r) => r.agent === agent)?.avgMs ?? null });
    };
    const doneThere = (j) => { try { return fs.existsSync(jobDoneFile(j)); } catch { return false; } };
    const newly = [];
    for (const j of running) {
      const due = dueForCheck(j.activity, now, gap);
      const activity = due ? observe(j.activity, activitySignature(runDir(j), j.log), now) : j.activity;
      // Opus's own run is timed from its takeover; it has no scorecard row of its own at first.
      const res = assessJob({ ...j, startedAt: j.takenOverAt || j.startedAt }, {
        now, limits: limitsOfAgent(j.agent), activityAt: activity?.at || 0, quietMs: idleMs ?? undefined,
        procAlive: alive(j.pid, cliOf(j)), doneFile: doneThere(j),
      });
      if (!due && !!j.stuck === res.stuck && !(res.notify && !j.stuckNotified)) continue;
      const flagged = store.update((s) => {
        const x = s.jobs.find((k) => k.id === j.id);
        if (!x || x.status !== "running") return false;
        if (activity) x.activity = activity;
        if (!res.stuck) { delete x.stuck; return false; }
        x.stuck = { reason: res.reason, at: x.stuck?.at || now };
        if (res.notify && !x.stuckNotified) { x.stuckNotified = now; return { ...x }; }
        return false;
      });
      if (flagged) newly.push(flagged);
    }
    for (const j of newly) {
      const who = j.worker || j.agent;
      store.log({ kind: "stuck", job: j.id, agent: j.agent, worker: j.worker, text: `looks stuck: ${j.stuck.reason}.` });
      let auto = "";
      if (!j.handedFrom && autoTakeoverOn(readMilk(readSettings()))) {
        try { takeOver(j.id, { auto: true, reason: `it looked stuck: ${j.stuck.reason}` }); auto = "handed to Opus automatically"; }
        catch (e) { store.log({ kind: "note", job: j.id, agent: j.agent, text: `not handed to Opus automatically: ${e.message}` }); }
      }
      tellOwner(`Job ${j.id} looks stuck`, `${who}: ${j.stuck.reason}. ${auto ? "Lead Chef intensity is high, so it was " + auto + "." : j.handedFrom ? "Opus already has it; you may want to stop it." : "Open her panel and press Give it to Opus."}`);
    }
  } catch (e) { store.log({ kind: "note", text: `Stuck check skipped: ${e.message}` }); }
}

const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function waitGone(pid, needle, ms = 5000) {
  const end = Date.now() + ms;
  while (alive(pid, needle) && Date.now() < end) pause(100);
  if (alive(pid, needle)) { killGroup(pid, "SIGKILL"); pause(300); }
  return !alive(pid, needle);
}

// "Give it to Opus": stop the worker (its partial changes and log stay where they are) and
// relaunch the same job as Opus in the same folder or worktree, in the same sandbox kind,
// with the original prompt, the partial diff and the last 50 log lines. The job keeps its
// id, files, guard snapshot (the guard checks the worker's and Opus's changes together), done
// file and review path; its card shows Opus as the worker. Throws with a reason on refusal.
export function takeOver(id, { auto = false, reason = "" } = {}) {
  const g = store.read().goal;
  if (!g || !["running", "paused"].includes(g.status)) throw new Error("No goal is running.");
  if (practiceMode()) throw new Error("Practice mode is on: nothing launches, so nothing can go to Opus.");
  const blocked = opusBlocked(claudeOf(readData()), { auto });
  if (blocked) throw new Error(`Opus can't take it now: ${blocked}.`);
  const box = boxProblem(OPUS.agent);
  if (box) throw new Error(`Opus can't run sandboxed: ${box}.`);
  // Claim it: "waiting" keeps the sweep off it while the worker stops, and Stop still covers it.
  const j = store.update((s) => {
    const x = s.jobs.find((k) => k.id === id);
    const problem = takeoverProblem(x);
    if (problem) return { problem };
    x.status = "waiting"; x.handingOver = Date.now();
    return { ...x };
  });
  if (j.problem) throw new Error(`Can't give it to Opus: ${j.problem}.`);
  const back = (extra = {}) => store.update((s) => { const x = s.jobs.find((k) => k.id === id); if (x) { x.status = "running"; delete x.handingOver; Object.assign(x, extra); } });
  if (alive(j.pid, cliOf(j))) killGroup(j.pid);
  waitGone(j.pid, cliOf(j));
  // It finished on its own just now: let the sweep take it the normal way.
  if (fs.existsSync(jobDoneFile(j))) { back(); throw new Error(`job ${id} just finished on its own; it goes to review.`); }
  keepTokens(true);
  const workerTokens = store.read().jobs.find((k) => k.id === id)?.tokens ?? null;
  const rd = runDir(j);
  const from = j.worker || (readData().agents || []).find((a) => a.id === j.agent)?.name || j.agent;
  const why = reason || (auto ? "it looked stuck" : "the owner handed it to Opus");
  const { diff, untracked } = partialDiff(rd, j.guardBefore?.head || "");
  const logTail = lastLines(readTail(j.log));
  const prompt = takeoverPrompt({ prompt: j.prompt, from, reason: why, diff, untracked, logTail });
  const logPath = j.log || path.join(store.dir, `job-${id}.log`);
  let child, tmp = j.tmp;
  try {
    if (!tmp || !fs.existsSync(tmp)) tmp = fs.mkdtempSync(path.join(os.tmpdir(), `constance-job-${id}-`));
    // Same rule as a normal launch: jobs since 1.50.2 (doneInTmp) write their
    // done file in the sandbox tmp, since the worktree's .constance/ is read-only.
    const doneDir = j.doneInTmp || !j.worktree ? tmp : rd;
    fs.mkdirSync(path.join(doneDir, ".constance"), { recursive: true });
    fs.appendFileSync(logPath, `\n--- ${new Date().toISOString()} ${from} stopped; handed to Opus (${why}) ---\n`);
    const fd = fs.openSync(logPath, "a");
    try {
      const b = sandboxLaunch(opusCommand(prompt), { agent: OPUS.agent, dir: rd, tmp, env: ENV, keyringAgents: [] });
      const [cmd, ...args] = b.cmd;
      child = spawn(cmd, args, { cwd: rd, env: b.env, detached: true, stdio: ["ignore", fd, fd] });
      child.unref();
    } finally { fs.closeSync(fd); }
  } catch (e) {
    // The worker is already stopped: the job goes on to the sweep as an exit without a done file.
    back({ tmp, summaryNote: `Opus couldn't launch: ${e.message}` });
    store.log({ kind: "note", job: id, agent: j.agent, worker: j.worker, text: `Job ${id} could not go to Opus: ${e.message}. Its worker was stopped, so it goes to review as it is.` });
    throw new Error(`Opus couldn't launch: ${e.message}`);
  }
  const now = Date.now();
  const kept = store.update((s) => {
    const x = s.jobs.find((k) => k.id === id);
    // Stop was pressed during the handover: it stays stopped, and Opus goes too.
    if (!x || x.status !== "waiting" || !x.handingOver) return false;
    x.handedFrom = { agent: x.agent, worker: x.worker || "", account: x.account?.label || "", pid: x.pid, at: now, auto, reason: why, ...(workerTokens !== null ? { tokens: workerTokens } : {}) };
    x.agent = OPUS.agent; x.worker = OPUS.worker; x.account = null;
    x.workerPrompt = x.prompt; x.prompt = prompt;
    x.status = "running"; x.pid = child.pid; x.tmp = tmp; x.log = logPath; x.takenOverAt = now;
    delete x.handingOver; delete x.stuck; delete x.activity;
    return true;
  });
  if (!kept) { killGroup(child.pid); throw new Error(`job ${id} was stopped during the handover.`); }
  store.log({ kind: "takeover", job: id, agent: OPUS.agent, worker: OPUS.worker, files: j.files || [], text: `${from} stopped and Opus took over${auto ? " automatically" : ""} (${why}).` });
  return { id, from };
}

export function takeoverCmd() {
  const id = Number(process.argv[3]);
  if (!Number.isInteger(id) || id < 1) fail("Usage: takeover ID");
  hooks.sweep();
  try { const r = takeOver(id); out(`Opus took over job ${id} from ${r.from}. Its card shows Opus now; it is reviewed like any other job.`); }
  catch (e) { fail(e.message); }
}

// Quiet desktop notice (no sound: only the reset cha-ching makes noise).
// Copied from constance.mjs, which still keeps its own for afterGoal() and
// friends — the stuck check's call lives here now.
function tellOwner(title, body) {
  try { spawnSync("notify-send", ["-a", "Constance", "-t", "10000", "-u", "normal", "-i", "dialog-warning", "-h", "boolean:suppress-sound:true", title, body], { env: ENV, timeout: 5000, stdio: "ignore" }); } catch {}
}
