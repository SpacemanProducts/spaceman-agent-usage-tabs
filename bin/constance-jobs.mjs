// Constance's job file, log and handoff prompts.
//
// State lives in <state>/constance/: jobs.json (the goal plus one entry per task: agent, folder, what it
// was told, status) and log.jsonl (every handoff, result and review, newest last). jobs.json is written
// atomically under a small lock, because the driver, Constance's own tool calls and the Stop button all
// touch it. After a restart everything needed to pick up again is in these two files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// "failed": a copy whose self-merge found its worktree dirty — it frees its
// copy slot and its files (never counted by copySlots or conflicts).
// "refused": the agent hit a wall it reported (paywall, quota, rate limit) —
// like "failed" it frees its files and is never reviewed or sent back.
export const STATUSES = ["waiting", "running", "finished", "accepted", "sent back", "stopped", "conflict", "failed", "refused"];

export function stateDir(env = process.env) {
  const base = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state");
  return path.join(base, "omarchy/agent-usage-tabs/constance");
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

export function openStore(dir = stateDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "jobs.json"), logFile = path.join(dir, "log.jsonl"), lock = path.join(dir, "jobs.lock");
  const read = () => {
    try { const d = JSON.parse(fs.readFileSync(file, "utf8")); return { goal: d.goal || null, jobs: Array.isArray(d.jobs) ? d.jobs : [], next: d.next || 1, guards: d.guards || {} }; }
    catch { return { goal: null, jobs: [], next: 1, guards: {} }; }
  };
  const write = (d) => { const tmp = file + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + "\n"); fs.renameSync(tmp, file); };
  // The lock dir holds a `pid` file with its owner's pid (same check as
  // withCounterLock in constance-instances.mjs). It is stale only when that pid
  // is dead — a live update may legitimately hold it far past 10 s — or when
  // there is no readable pid and the lock is over 10 s old. A lock dir with
  // anything in it besides `pid`, or a non-directory at the lock path, is not
  // ours to break and is left alone.
  // Returns what made it stale ({ holder }: the dead pid, or 0 for an old
  // pid-less lock), or null when the lock must be left alone.
  const staleLock = () => {
    let holder = 0;
    try { holder = parseInt(fs.readFileSync(path.join(lock, "pid"), "utf8"), 10) || 0; } catch {}
    if (holder > 0) return pidAlive(holder) ? null : { holder };
    try {
      const st = fs.statSync(lock);
      if (!st.isDirectory() || Date.now() - st.mtimeMs <= 10000) return null;
      return fs.readdirSync(lock).every((n) => n === "pid") ? { holder: 0 } : null;
    } catch { return null; }
  };
  // Break a verified-stale lock atomically: rename it aside (freeing the lock
  // path in one step, so a waiter can grab it) then remove the aside copy. If
  // the rename fails someone else already broke it; never unlink `lock` itself.
  // Between the check and the rename another waiter may have broken it and
  // taken a fresh lock: the aside copy is re-checked, and a lock that is not
  // the one judged stale goes straight back (or, if that fails, is left as is).
  const breakLock = (seen) => {
    const aside = `${lock}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try { fs.renameSync(lock, aside); } catch { return; }
    let now = 0;
    try { now = parseInt(fs.readFileSync(path.join(aside, "pid"), "utf8"), 10) || 0; } catch {}
    let fresh = false;
    try { fresh = Date.now() - fs.statSync(aside).mtimeMs <= 10000; } catch {}
    if (now !== seen.holder || (seen.holder === 0 && fresh)) { try { fs.renameSync(aside, lock); } catch {} return; }
    try { fs.rmSync(aside, { recursive: true, force: true }); } catch {}
  };
  // Run fn(state) under the lock and save what it returns state as.
  const update = (fn) => {
    for (let i = 0; ; i++) {
      try { fs.mkdirSync(lock); break; } catch {
        const seen = staleLock();
        if (seen) { breakLock(seen); continue; }
        if (i > 200) throw new Error("job file is locked");
        sleepSync(25);
      }
    }
    try { fs.writeFileSync(path.join(lock, "pid"), String(process.pid)); }
    catch (e) { try { fs.rmSync(lock, { recursive: true, force: true }); } catch {} throw e; }
    try { const d = read(); const out = fn(d); write(d); return out; }
    finally {
      try {
        if (parseInt(fs.readFileSync(path.join(lock, "pid"), "utf8"), 10) === process.pid)
          fs.rmSync(lock, { recursive: true, force: true });
      } catch {}
    }
  };
  const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ at: Date.now(), ...entry }) + "\n");
  const readLog = (n = 200) => {
    if (typeof n !== "number") n = 200;
    if (n <= 0) return [];
    try { return fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).slice(-n).map((l) => JSON.parse(l)); }
    catch { return []; }
  };
  return { dir, file, logFile, read, update, log, readLog };
}

// Two file lists overlap when a path is the same as, or inside, a path in the other list.
export function overlaps(a = [], b = []) {
  const norm = (p) => String(p).replace(/^\.\//, "").replace(/\/+$/, "");
  const hits = [];
  for (const x of a.map(norm)) for (const y of b.map(norm)) {
    if (x === y || x.startsWith(y + "/") || y.startsWith(x + "/") || x === "." || y === ".") hits.push(x === y ? x : `${x} ~ ${y}`);
  }
  return [...new Set(hits)];
}

// The jobs in the same project whose files overlap these. Finished jobs still
// count: a worktree copy's branch isn't merged until review accepts it, so its
// files are just as spoken for as a running job's.
export function conflicts(jobs, dir, files) {
  // "conflict" jobs keep their worktree and branch for the owner, so their files stay reserved too.
  return jobs.filter((j) => ["held", "running", "waiting", "finished", "conflict"].includes(j.status) && (j.repo || j.dir) === dir && overlaps(j.files, files).length > 0);
}

export const doneFile = (dir, id) => path.join(dir, ".constance", `done-${id}.json`);

// The handoff prompt, self-contained so the agent needs no other context: a folder check first, a git
// status check and what not to touch, the task, tests and build, its own commit (never a push or
// deploy unless the task says so), a plain-text report, and the done file last. With no files listed
// the job is read-only: the agent changes nothing and only reports.
export function handoffPrompt({ id, dir, task, files = [], account = null, worktree = "", branch = "", mainDir = "" }, extra = "") {
  const readOnly = !files || files.length === 0;
  const runDir = worktree || dir;
  return [
    worktree
      ? `Check: this job is for the git worktree ${runDir} (branch ${branch}) of the project ${mainDir || dir}. Run \`pwd\` first; if it is not exactly ${runDir}, stop now and change nothing.`
      : `Check: this job is for the project folder ${dir}. Run \`pwd\` first; if it is not exactly ${dir}, stop now and change nothing.`,
    worktree
      ? `Then run \`git status\` and \`git branch --show-current\`; you should be on ${branch}. Other Constance copies work in their own worktrees at the same time: never touch the main checkout at ${mainDir || dir} or another worktree.`
      : `Then run \`git status\`. Other agents may be working in this folder at the same time: never touch, stage, revert or commit changes you did not make.`,
    ``,
    `Task (job ${id}, from Constance):`,
    String(task).trim(),
    ...(account?.label ? [``, `Account: this run is on the "${account.label}" account.`] : []),
    ``,
    readOnly
      ? `This is a read-only job: change nothing, create nothing, delete nothing.`
      : `Only edit these files: ${files.join(", ")}. Everything else is off-limits; if the task needs other files, say so in your report instead of editing them.`,
    `Run the project's tests and build, if it has them, and make sure they pass.`,
    `Don't commit, stage, stash or run any other git command that writes: this folder's git data is read-only for you. Leave your changes in the working tree; Constance commits exactly the files you were allowed to change.`,
    `To check QML, use \`QT_QPA_PLATFORM=offscreen qml6 <file>\`.`,
    `Do not push or deploy${branch ? " or merge" : ""} unless the task explicitly says to.`,
    ``,
    `Report in plain text: what you changed, the test and build results, and which files you touched. No screenshots unless checking the look itself is the task. If you could not finish, say why in a few lines and stop.`,
    ``,
    `Last step, even if you could not finish: write the file ${doneFile(runDir, id)} containing JSON like {"summary": "what you did or why you stopped, in a few lines", "files": ["the files you changed"]}.`,
    ...(extra ? ["", extra] : []),
  ].join("\n");
}

// Finished jobs waiting for review, oldest finish first (two that finish together are reviewed in order).
// A job the sweep just marked finished is "settling" until that sweep has run
// its guard and decided on a self-merge (milliseconds to seconds); a marker
// older than SETTLE_MS is ignored, in case the sweeping process died. A job
// that is settling or self-merging is still in Constance's own hands: `wait`
// must not hand it out and `review` refuses it.
export const SETTLE_MS = 60000;
export const settling = (j, now = Date.now()) => !!j.settling && now - j.settling < SETTLE_MS;
export const inHand = (j, now = Date.now()) => !!j.selfMerging || settling(j, now);

export function reviewQueue(jobs) {
  return jobs.filter((j) => j.status === "finished").sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0) || a.id - b.id);
}
