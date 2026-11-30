// Constance instances: three parallel Constances (A, B, C) sharing one plugin.
// Each keeps its own state dir so every instance's history survives: A uses the
// existing constance state dir unchanged, B and C use sibling dirs. Job numbers
// come from ONE counter in a shared dir so `constance/job-N` branches never
// collide, and each git repository is claimed by at most one live instance.
//
//   stateDir(id, base)   the instance's state dir (base = stateDir() from
//                        constance-jobs.mjs)
//   sharedDir(base)      the shared dir: job counter, repo claims
//   nextJobId(shared, stateDirs)   next free job number, under an exclusive
//                        O_EXCL lock file, seeded once from every instance's
//                        jobs.json
//   branchFor(id, jobId) / worktreeFor(id, jobId, env)
//   claimRepo(id, dir, shared, opts)   one Constance per git repository; returns
//                        { repo, release() }, throws when another LIVE instance
//                        holds it. opts.pid (default process.pid) is the pid
//                        recorded in the claim — pass the instance's long-lived
//                        driver pid when claiming from a short-lived command.
//                        releaseRepo(id, dir, shared, opts) releases on stop;
//                        repoHolder(dir, shared, opts) reports the LIVE holder.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { safeGit, gitDirOf } from "./constance-git.mjs";
import { worktreeRoot } from "./constance-worktree.mjs";

export const INSTANCES = ["A", "B", "C"];

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
const checkId = (id) => {
  if (!INSTANCES.includes(id)) throw new Error(`unknown Constance instance "${id}" (one of ${INSTANCES.join(", ")})`);
  return id;
};

export function stateDir(id, base) {
  checkId(id);
  return id === "A" ? base : `${base}-${id.toLowerCase()}`;
}

export function sharedDir(base) { return `${base}-shared`; }

// The highest job number any instance has already used: every numeric job id in
// each jobs.json, plus each store's `next` counter (which counts from 1, so the
// highest id it implies is next - 1). 0 when there is nothing yet.
function maxJobId(stateDirs) {
  let max = 0;
  for (const dir of stateDirs) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8")); } catch { continue; }
    for (const j of Array.isArray(d.jobs) ? d.jobs : []) {
      const n = Number(j && j.id);
      if (Number.isInteger(n) && n > max) max = n;
    }
    const next = Number(d.next);
    if (Number.isInteger(next) && next - 1 > max) max = next - 1;
  }
  return max;
}

// One short exclusive section: an O_EXCL lock file holding this pid. A lock
// whose pid is gone is stale and taken over; an ownerless one after 30 s (same
// rule as constance-mergelock). Only the owner removes it.
function withCounterLock(lock, fn, { waitMs = 10000, pollMs = 25 } = {}) {
  const pid = process.pid, until = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      fs.writeFileSync(fd, String(pid));
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let holder = 0;
      try { holder = parseInt(fs.readFileSync(lock, "utf8"), 10) || 0; } catch {}
      if (holder > 0 ? !pidAlive(holder)
          : (() => { try { return Date.now() - fs.statSync(lock).mtimeMs > 30000; } catch { return false; } })()) {
        try { fs.unlinkSync(lock); } catch {}
        continue;
      }
      if (Date.now() > until) throw new Error("job id counter is locked by another Constance");
      sleepSync(pollMs);
    }
  }
  try { return fn(); }
  finally {
    try { if (parseInt(fs.readFileSync(lock, "utf8"), 10) === pid) fs.unlinkSync(lock); } catch {}
  }
}

// The next job number, unique across every instance. `shared` is sharedDir(base);
// `stateDirs` is every instance's stateDir (used once, to seed the counter).
export function nextJobId(shared, stateDirs) {
  fs.mkdirSync(shared, { recursive: true });
  const counter = path.join(shared, "job-counter");
  return withCounterLock(`${counter}.lock`, () => {
    let next;
    try { next = parseInt(fs.readFileSync(counter, "utf8"), 10); } catch {}
    if (!Number.isInteger(next) || next < 1) next = maxJobId(stateDirs) + 1;
    fs.writeFileSync(counter, `${next + 1}\n`);
    return next;
  });
}

export function branchFor(id, jobId) {
  id = checkId(id);
  return `constance${id === "A" ? "" : `-${id.toLowerCase()}`}/job-${jobId}`;
}

// A keeps today's path unchanged; B and C get a subfolder per instance so their
// worktrees can never collide with A's (or each other's) job-N folders.
export function worktreeFor(id, jobId, env = process.env) {
  id = checkId(id);
  const root = worktreeRoot(env);
  return id === "A" ? path.join(root, `job-${jobId}`) : path.join(root, id.toLowerCase(), `job-${jobId}`);
}

// The repository's identity is its common git dir: a linked worktree resolves
// to the same dir as the main checkout, so one claim covers the whole repo.
export function repoKey(dir, env = process.env) {
  const r = safeGit(dir, ["rev-parse", "--git-common-dir"], { env });
  if (r.status !== 0) throw new Error(`not a git repository: ${dir}`);
  const out = (r.stdout || "").trim();
  if (!out) throw new Error(`could not resolve the git dir of ${dir}`);
  let p = path.isAbsolute(out) ? out : path.resolve(dir, out);
  if (!fs.existsSync(p)) {
    const gd = gitDirOf(dir);
    if (gd) { const alt = path.resolve(gd, out); if (fs.existsSync(alt)) p = alt; }
  }
  try { p = fs.realpathSync(p); } catch {}
  return p;
}

const claimsDir = (shared) => path.join(shared, "repos");
const claimFile = (shared, key) => path.join(claimsDir(shared), `${createHash("sha1").update(key).digest("hex")}.json`);
const readClaim = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

// Remove the claim at `file` only when it is still the same bytes the caller
// just judged stale. The file is renamed aside first — claims are only ever
// created with O_EXCL and never overwritten, so whatever the rename moves is
// exactly what sat at `file` — then re-read and unlinked only on an exact
// content match. A different claim means a racer replaced the stale one
// between our read and the rename: it is restored (link+unlink, which fails
// rather than clobber if `file` was re-created meanwhile) or left aside, and
// false is returned so the caller reports the repo as held instead of
// deleting a live claim. A vanished file returns true so the wx retry runs.
function dropClaim(file) {
  let before;
  try { before = fs.readFileSync(file, "utf8"); } catch { return true; }
  const aside = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try { fs.renameSync(file, aside); } catch { return true; }
  let after;
  try { after = fs.readFileSync(aside, "utf8"); } catch { after = null; }
  if (after === before) { try { fs.unlinkSync(aside); } catch {} return true; }
  try { fs.linkSync(aside, file); fs.unlinkSync(aside); } catch {}
  return false;
}

// Claim `dir`'s repository for instance `id`. Throws when another LIVE instance
// holds it; a dead holder's claim is taken over. Returns { repo, release() }.
// opts.pid is stored in the claim (default process.pid): a short-lived command
// can record the instance's long-lived driver pid so the claim stays live.
export function claimRepo(id, dir, shared, { env = process.env, pid = process.pid } = {}) {
  id = checkId(id);
  const repo = repoKey(dir, env);
  fs.mkdirSync(claimsDir(shared), { recursive: true });
  const file = claimFile(shared, repo);
  const claim = { instance: id, pid, repo, at: Date.now() };
  for (;;) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeFileSync(fd, JSON.stringify(claim));
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const held = readClaim(file);
      const holderAlive = held && pidAlive(held.pid);
      if (held && held.instance !== id && holderAlive) {
        throw new Error(`repo ${repo} is already claimed by Constance ${held.instance}`);
      }
      // Same instance re-claiming, or a dead holder: take the claim over —
      // but only the stale claim we just read, never a racer's fresh one.
      if (!dropClaim(file)) {
        const now = readClaim(file);
        throw new Error(`repo ${repo} is already claimed${now && now.instance ? ` by Constance ${now.instance}` : ""}`);
      }
    }
  }
  return { repo, release: () => releaseClaim(file, id, pid) };
}

function releaseClaim(file, id, pid) {
  const held = readClaim(file);
  if (held && held.instance === id && held.pid === pid) { try { fs.unlinkSync(file); } catch {} }
}

// Release on stop: removes the claim only when it is this instance's and was
// recorded under opts.pid (default process.pid).
export function releaseRepo(id, dir, shared, { env = process.env, pid = process.pid } = {}) {
  id = checkId(id);
  releaseClaim(claimFile(shared, repoKey(dir, env)), id, pid);
}

// The LIVE claim on `dir`'s repository, as { instance, pid }, or null when
// there is none or its recorded pid is gone. Read-only.
export function repoHolder(dir, shared, { env = process.env } = {}) {
  const held = readClaim(claimFile(shared, repoKey(dir, env)));
  if (held && pidAlive(held.pid)) return { instance: held.instance, pid: held.pid };
  return null;
}
