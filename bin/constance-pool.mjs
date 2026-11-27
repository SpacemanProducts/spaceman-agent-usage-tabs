// The Devin session pool shared by Constance instances A, B and C: at most
// `max` (10 by default, lowered by constanceMaxCopies) Devin sessions run at
// once across all of them. The state is one JSON file in a shared dir the
// caller picks; every mutation runs inside constance-mergelock's withLock, so
// separate processes can't interleave a read-modify-write. Slots are owned by
// a pid: a dead holder's slot is pruned on the next acquire/release, a live
// one is never stale. `memoryOk` is the pool-wide ramp check — the same free
// memory floor as constance-ramp (max(2 GiB, 10% of total)) evaluated once
// per start, with the start spacing counted across ALL instances via the
// pool's shared lastStartAt.
//
//   acquire(shared, {instance, jobId, pid, max}) -> {ok:true, running} |
//       {ok:false, reason:"pool full", running}
//   release(shared, jobId) -> true when a slot was removed
//   nextInstance([{instance, ready, running}]) -> instance | null
//   planningAllowed(instance, claudeSessionPct) -> boolean
//   memoryOk(shared, {proc, machine, now, gapMs}) -> {ok, reason}
import fs from "node:fs";
import path from "node:path";
import { withLock } from "./constance-mergelock.mjs";
import { readMachine, roomForCopy } from "./constance-ramp.mjs";

export const MAX_COPIES = 10;
export const POOL_FILE = "devin-pool.json";
// Claude's limits are shared by the instances; near the limit the later
// letters stop planning first while their running Devins keep landing.
// A keeps its existing pace rules (the 90% pause stays).
export const PLANNING_STOP = { A: 90, B: 75, C: 80 };

const pidAlive = (pid) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

const poolFile = (shared) => path.join(shared, POOL_FILE);
const lockFile = (shared) => path.join(shared, `${POOL_FILE}.lock`);
const checkShared = (shared) => {
  if (typeof shared !== "string" || !shared) throw new TypeError(`pool shared dir must be a non-empty path, got ${String(shared)}`);
};

// { slots: {jobId: {instance, pid, at}}, lastStartAt }. A missing or
// unreadable file reads as an empty pool.
function readPool(shared) {
  try {
    const p = JSON.parse(fs.readFileSync(poolFile(shared), "utf8"));
    const slots = p && typeof p.slots === "object" && p.slots ? p.slots : {};
    return { slots, lastStartAt: Number(p?.lastStartAt) || 0 };
  } catch { return { slots: {}, lastStartAt: 0 }; }
}

function writePool(shared, pool) {
  fs.mkdirSync(shared, { recursive: true });
  const tmp = `${poolFile(shared)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pool));
  fs.renameSync(tmp, poolFile(shared));
}

// Drop slots whose holder pid is gone. `alive` is injectable for tests.
function prune(pool, alive = pidAlive) {
  for (const [jobId, s] of Object.entries(pool.slots)) {
    if (!alive(Number(s?.pid))) delete pool.slots[jobId];
  }
}

// Take a pool slot for one Devin session. Never waits for a free slot: a
// full pool answers {ok:false, reason:"pool full", running} at once. The
// critical section is a few file ops, so the lock is only ever held for
// microseconds; withLock's own wait covers a live holder mid-write.
export function acquire(shared, { instance = "", jobId, pid = process.pid, max = MAX_COPIES, now = Date.now(), alive = pidAlive } = {}) {
  checkShared(shared);
  if (jobId === undefined || jobId === null || jobId === "") throw new TypeError("acquire needs a jobId");
  const self = Number(pid);
  if (!Number.isInteger(self) || self <= 0) throw new TypeError(`acquire pid must be a positive integer, got ${String(pid)}`);
  const cap = Number.isFinite(Number(max)) && Number(max) >= 1 ? Math.floor(Number(max)) : MAX_COPIES;
  return withLock(lockFile(shared), () => {
    const pool = readPool(shared);
    prune(pool, alive);
    const running = Object.keys(pool.slots).length;
    if (running >= cap) {
      writePool(shared, pool);
      return { ok: false, reason: "pool full", running };
    }
    pool.slots[jobId] = { instance: String(instance), pid: self, at: now };
    writePool(shared, pool);
    return { ok: true, running: running + 1 };
  });
}

// Give a slot back. Prunes dead holders on the way through. Returns true
// when the jobId actually held a slot.
export function release(shared, jobId, { alive = pidAlive } = {}) {
  checkShared(shared);
  return withLock(lockFile(shared), () => {
    const pool = readPool(shared);
    prune(pool, alive);
    const had = Object.prototype.hasOwnProperty.call(pool.slots, jobId);
    delete pool.slots[jobId];
    writePool(shared, pool);
    return had;
  });
}

const RANK = { A: 0, B: 1, C: 2 };
const rank = (i) => (RANK[i] ?? 99);

// Which instance gets the next free slot: only ones with ready work, the
// fewest running first, ties to A then B then C (then name order). null
// when nobody has ready work.
export function nextInstance(copies) {
  const ready = (Array.isArray(copies) ? copies : []).filter((c) => c && Number(c.ready) > 0);
  if (ready.length === 0) return null;
  ready.sort((a, b) =>
    (Number(a.running) || 0) - (Number(b.running) || 0) ||
    rank(a.instance) - rank(b.instance) ||
    String(a.instance).localeCompare(String(b.instance)));
  return ready[0].instance;
}

// May this instance keep planning (delegating edits to its Devins)? Claude's
// session meter is shared, so B stops at 75% and C at 80%; A keeps the
// existing 90% pace line. No reading -> allowed (can't prove the wall).
export function planningAllowed(instance, claudeSessionPct) {
  const pct = Number(claudeSessionPct);
  if (!Number.isFinite(pct)) return true;
  return pct < (PLANNING_STOP[instance] ?? PLANNING_STOP.A);
}

// The pool-wide memory gate, checked once per start: the ramp's free-memory
// rule (max(2 GiB, 10% of MemTotal)) against a fresh /proc read, with
// `running` = live slots across ALL instances and `lastStartAt` = the last
// start ANY instance made, so starts stay spaced pool-wide. On ok the start
// is stamped into the pool file — call it once per intended start, right
// before acquire. `machine` and `gapMs` are injectable for tests.
export function memoryOk(shared, { proc, machine, now = Date.now(), gapMs, alive = pidAlive } = {}) {
  checkShared(shared);
  return withLock(lockFile(shared), () => {
    const pool = readPool(shared);
    prune(pool, alive);
    const m = machine === undefined ? readMachine(proc) : machine;
    const r = roomForCopy(m, {
      running: Object.keys(pool.slots).length,
      lastStartAt: pool.lastStartAt,
      now,
      gapMs,
    });
    if (r.ok) {
      pool.lastStartAt = now;
      writePool(shared, pool);
    }
    return r;
  });
}
