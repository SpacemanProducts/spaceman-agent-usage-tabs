// Constance's merge lock: every merge into a project's branch (self-merge,
// accept, the revert of a send-back) runs one at a time across her separate
// processes. The lock is a directory with an `owner` file holding the holder's
// pid, published in a single rename so the path never exists without its
// owner (a crashed publisher can only leave a `<lock>.*.new` sibling behind,
// never an ownerless `lock`). It is stale when that process is gone OR when
// the pid was recycled: a sidecar `<lock>.start` records the holder's pid and
// its start time (field 22 of /proc/<pid>/stat, in clock ticks since boot),
// and a live pid whose current start time differs belongs to a different
// process, so the lock is stale. The record lives OUTSIDE the lock dir — the
// dir itself stays a single `owner` file, which the self-merge race e2e
// asserts on. A lock without a matching `<lock>.start` (old format, a host
// without /proc, or the brief window before the sidecar is written) keeps
// the pid-only rule. A lock that is merely old is still held, because a
// self-merge keeps it through a rebase and a whole test suite. An ownerless
// lock dir (left by an older version) is stale after STALE_NO_OWNER_MS.
// Only the owner ever removes it.
//
// withLock is strictly synchronous: fn must not return a promise. If it does,
// the lock is released and an Error is thrown — there is no async variant,
// because every critical section it guards is spawnSync-based anyway.
import fs from "node:fs";
import path from "node:path";

export const STALE_NO_OWNER_MS = 30000;
// Every mutation of the lock path (the publish rename, the stale check +
// corpse-aside rename + owner check/put-back) runs under this guard mutex so
// two contenders can never interleave them: without it, a slow contender that
// judged a corpse stale could rename a LIVE lock aside after another
// contender published it, and the put-back then failed because `lock` had
// been re-created — two holders inside fn at once. The guard is held only
// for those few syscalls, so a guard dir older than GUARD_STALE_MS is
// certainly orphaned (its holder crashed mid-step) and is broken outright.
export const GUARD_STALE_MS = 10000;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
const ownerOf = (lock) => {
  try { return Number(fs.readFileSync(path.join(lock, "owner"), "utf8").trim()) || 0; } catch { return 0; }
};
// The raw owner text, for the takeover check: "" vs a pid is not enough —
// two different dead pids both read stale, so the takeover remembers exactly
// what it judged and only deletes the corpse if the moved dir still matches.
const ownerTextOf = (lock) => {
  try { return fs.readFileSync(path.join(lock, "owner"), "utf8").trim(); } catch { return null; }
};
// The owner's process start time, recorded beside the lock as `<lock>.start`
// holding "<pid> <start>" so a recycled pid cannot keep a dead holder's lock
// alive. It is keyed by pid: in the window between a new owner's publish
// rename and its sidecar write, a leftover sidecar names the OLD pid and is
// ignored, so it can never condemn a live lock. The sidecar follows the lock
// dir through takeover renames (aside and put-back move both). null when
// absent or unparsable.
const sidecarOf = (lock) => {
  try {
    const [pid, start] = fs.readFileSync(`${lock}.start`, "utf8").trim().split(/\s+/);
    const p = Number(pid);
    return Number.isInteger(p) && p > 0 && start ? { pid: p, start } : null;
  } catch { return null; }
};
// Field 22 of /proc/<pid>/stat is the start time in clock ticks since boot.
// `comm` (field 2) may contain spaces and parens, so the numeric fields are
// parsed after the LAST ')': rest[0] is field 3 (state), making field 22
// rest[19]. Returns null when /proc is unavailable or the pid is gone.
export const readStartTime = (pid, proc = process.env.CONSTANCE_PROC || "/proc") => {
  try {
    const stat = fs.readFileSync(path.join(proc, String(pid), "stat"), "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const t = Number(rest[19]);
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
};

// Why the lock at `lock` can be taken over, or "" while it is really held.
export function staleReason(lock, { now = Date.now(), alive = pidAlive, startTime = readStartTime } = {}) {
  let st;
  try { st = fs.statSync(lock); } catch { return ""; }   // gone: just retry
  const owner = ownerOf(lock);
  if (owner) {
    if (!alive(owner)) return `holder ${owner} is gone`;
    // A recorded start time that no longer matches means the pid was
    // recycled by an unrelated process: the real holder is dead. No record
    // (old-format lock, no /proc at acquire, or a sidecar still naming a
    // previous owner) keeps the pid-only rule, and an unreadable current
    // start time is never proof of staleness.
    const rec = sidecarOf(lock);
    if (rec && rec.pid === owner) {
      const actual = startTime(owner);
      if (actual !== null && actual !== undefined && String(actual) !== rec.start)
        return `holder ${owner} is a recycled pid`;
    }
    return "";
  }
  return now - st.mtimeMs > STALE_NO_OWNER_MS ? "no holder recorded" : "";
}

// Run fn() holding the lock. Waits up to waitMs for a live holder, then throws
// "another merge is still running". pid is this process (tests pass others);
// numeric strings and bigints are coerced to the number they name, anything
// else throws before the lock is touched.
export function withLock(lock, fn, { waitMs = 10000, pollMs = 25, pid = process.pid, alive = pidAlive, startTime = readStartTime } = {}) {
  const self = Number(pid);
  if (!Number.isInteger(self) || self <= 0) throw new TypeError(`withLock pid must be a positive integer, got ${String(pid)}`);
  if (typeof lock !== "string" || !lock) throw new TypeError(`withLock lock must be a non-empty path string, got ${String(lock)}`);
  const until = Date.now() + waitMs;
  // Every error a racer can hit while publishing or moving the lock means the
  // same thing — someone else got there first (or the path is blocked): look
  // again, never crash. Real errors (missing parent dir, EACCES, ...) still
  // propagate from the staging mkdir.
  const raced = new Set(["ENOENT", "EEXIST", "ENOTEMPTY", "EISDIR", "ENOTDIR", "EBUSY"]);
  const gmutex = `${lock}.tmutex`;
  const takeGuard = () => {
    for (;;) {
      try { fs.mkdirSync(gmutex); return; } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      try {
        if (Date.now() - fs.statSync(gmutex).mtimeMs > GUARD_STALE_MS) {
          try { fs.rmdirSync(gmutex); } catch {}
          continue;
        }
      } catch { continue; }   // guard vanished mid-check: retry the mkdir now
      if (Date.now() > until) throw new Error("another merge is still running");
      sleepSync(pollMs);
    }
  };
  const dropGuard = () => { try { fs.rmdirSync(gmutex); } catch {} };
  for (;;) {
    // One guard hold = one look at (and maybe one mutation of) the lock path.
    // fn runs outside the guard; the owner's own release needs none either.
    let outcome;
    takeGuard();
    try {
      outcome = null;
      if (!fs.existsSync(lock)) {
        // Stage the lock next to its final path WITH `owner` already inside,
        // then publish it with one rename. `lock` therefore never exists as a
        // dir without an owner, so a contender's takeover rename can never move
        // aside a half-made lock belonging to a live new owner — the old bug:
        // staleReason judged a dead-holder corpse, a new owner mkdir'd `lock`
        // but had not written `owner` yet, and the contender's rename moved the
        // NEW lock aside.
        const tmp = `${lock}.${self}-${Date.now()}-${Math.random().toString(36).slice(2)}.new`;
        try {
          fs.mkdirSync(tmp);
          fs.writeFileSync(path.join(tmp, "owner"), String(self));
          fs.renameSync(tmp, lock);
          // Record this holder's start time beside the lock so a recycled
          // pid cannot keep it alive-looking. Best-effort: without it the
          // lock simply keeps the pid-only rule. Written only after the
          // publish rename won, so a loser never plants a sidecar.
          try {
            const started = startTime(self);
            if (started !== null && started !== undefined && Number.isFinite(Number(started)))
              fs.writeFileSync(`${lock}.start`, `${self} ${started}`);
          } catch {}
          outcome = "acquired";
        } catch (e) {
          try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
          if (!raced.has(e.code)) throw e;
          // `lock` is taken or blocked: fall through and contend for it.
        }
      }
      if (!outcome) {
        if (staleReason(lock, { alive, startTime }) === "") {
          outcome = "held";
        } else {
          // Stale: take it over atomically by renaming the corpse aside first.
          // rename(2) moves exactly one path — the first contender to rename wins
          // and every other rename gets ENOENT — so two waiters can never both
          // delete-and-recreate `lock` and each believe they hold it. The whole
          // check + rename + verify runs under the guard, so nothing can slip a
          // live lock in between the judgement and the rename.
          const judged = ownerTextOf(lock);
          // Re-check staleReason while still holding the guard, right before
          // the aside-rename: the owner may have released (release needs no
          // guard) or the corpse may no longer read stale.
          if (staleReason(lock, { alive, startTime }) === "") {
            outcome = "held";
          } else {
            const aside = `${lock}.gone-${self}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            try {
              fs.renameSync(lock, aside);
              // The start-time record moves with the corpse so the
              // re-verification below judges the same evidence.
              try { fs.renameSync(`${lock}.start`, `${aside}.start`); } catch {}
            } catch (e2) {
              if (!raced.has(e2.code)) throw e2;
              outcome = "contend";   // gone or blocked: look again
            }
            if (!outcome) {
              // Whatever now sits at `aside` may not be the corpse we judged:
              // it is the corpse only if the owner text is unchanged AND it
              // still reads stale; anything else is put back — or, if `lock`
              // was re-created meanwhile, left in place with a note rather
              // than deleted.
              if (ownerTextOf(aside) === judged && staleReason(aside, { alive, startTime }) !== "") {
                try { fs.rmSync(aside, { recursive: true, force: true }); } catch {}
                try { fs.rmSync(`${aside}.start`, { force: true }); } catch {}
              } else {
                let back = false;
                if (!fs.existsSync(lock)) {
                  try { fs.renameSync(aside, lock); back = true; } catch {}
                  if (back) { try { fs.renameSync(`${aside}.start`, `${lock}.start`); } catch {} }
                }
                if (!back) {
                  try {
                    fs.writeFileSync(path.join(aside, "constance-mergelock-note"),
                      `moved aside during a takeover race and could not be put back: ${lock} was re-created meanwhile\n`);
                  } catch {}
                }
              }
              outcome = "contend";
            }
          }
        }
      }
    } finally {
      dropGuard();
    }
    if (outcome === "acquired") break;
    if (outcome === "held") {
      if (Date.now() > until) throw new Error("another merge is still running");
      sleepSync(pollMs);
    }
    // "contend": loop straight back — someone else just moved things.
  }
  try {
    const out = fn();
    if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") {
      throw new Error("withLock fn returned a promise; withLock is synchronous and the lock is already released — keep fn synchronous");
    }
    return out;
  } finally {
    if (ownerOf(lock) === self) {
      try { fs.rmSync(lock, { recursive: true, force: true }); } catch {}
      // Drop our start-time record too — but only if it is still ours (a
      // pid-keyed leftover from a previous holder is simply overwritten by
      // the next acquirer, never deleted under it).
      const rec = sidecarOf(lock);
      if (rec && rec.pid === self) { try { fs.rmSync(`${lock}.start`, { force: true }); } catch {} }
    }
  }
}
