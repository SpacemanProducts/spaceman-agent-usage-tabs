// Constance's merge lock, recycled-pid rule: a live pid whose recorded start
// time no longer matches belongs to a different process, so its lock is stale
// and is taken over; a matching record, a missing sidecar, a sidecar naming a
// different pid, or an unreadable current start time all keep the pid-only
// rule. All pids/start times are injected — nothing is spawned. Everything
// lives in a mkdtemp folder (/var/tmp, never the live plugin folder), removed on exit.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { withLock, staleReason } from "./constance-mergelock.mjs";

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Never inside the checkout when it is the live plugin folder: the shell
// reloads every plugin on each write there (bin/scratch-root.mjs).
const root = makeScratchDir("constance-mlrec-", { bases: ["/var/tmp", { dir: CHECKOUT, prefix: ".cthome.mlrec-" }] });
assert.ok(root, "no scratch folder outside the Omarchy plugins folder");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const HOLDER = 4321;
const SELF = 987654;
// A lock dir with `owner` = HOLDER and, when `start` is given, a
// `<lock>.start` sidecar "<HOLDER> <start>".
const fakeLock = (name, start) => {
  const lock = path.join(root, name);
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner"), String(HOLDER));
  if (start !== undefined) fs.writeFileSync(`${lock}.start`, `${HOLDER} ${start}`);
  return lock;
};
const aliveFor = (pid) => (p) => p === pid;

// (1) Live pid, sidecar start differs from the current one: the pid was
// recycled, the lock is stale, and withLock takes it over and runs fn.
{
  const lock = fakeLock("recycled", "111");
  const opts = { alive: aliveFor(HOLDER), startTime: () => 222, pid: SELF };
  assert.match(staleReason(lock, opts), /recycled/);
  const v = withLock(lock, () => "took it", { ...opts, waitMs: 1000 });
  assert.equal(v, "took it");
  assert.equal(fs.existsSync(lock), false, "released after takeover");
  assert.equal(fs.existsSync(`${lock}.start`), false, "sidecar removed after release");
}

// (2) Live pid, sidecar start matches the current one: really held. staleReason
// is "" and withLock with a short wait refuses.
{
  const lock = fakeLock("match", "111");
  const opts = { alive: aliveFor(HOLDER), startTime: () => 111, pid: SELF };
  assert.equal(staleReason(lock, opts), "");
  assert.throws(() => withLock(lock, () => { throw new Error("must not run"); }, { ...opts, waitMs: 100 }),
    /another merge is still running/);
  assert.equal(fs.readFileSync(path.join(lock, "owner"), "utf8"), String(HOLDER), "holder's lock untouched");
}

// (3) No sidecar at all (old format): the pid-only rule applies — live pid, held.
{
  const lock = fakeLock("nosidecar");
  const opts = { alive: aliveFor(HOLDER), startTime: () => 999, pid: SELF };
  assert.equal(staleReason(lock, opts), "");
  assert.throws(() => withLock(lock, () => 1, { ...opts, waitMs: 100 }), /another merge is still running/);
}

// (4) Sidecar names a different pid than the owner: ignored, pid-only rule — held.
{
  const lock = path.join(root, "othersidecar");
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner"), String(HOLDER));
  fs.writeFileSync(`${lock}.start`, `9999 111`);
  const opts = { alive: aliveFor(HOLDER), startTime: () => 222, pid: SELF };
  assert.equal(staleReason(lock, opts), "");
  assert.throws(() => withLock(lock, () => 1, { ...opts, waitMs: 100 }), /another merge is still running/);
}

// (5) startTime cannot be read (null): never proof of staleness — held.
{
  const lock = fakeLock("unreadable", "111");
  const opts = { alive: aliveFor(HOLDER), startTime: () => null, pid: SELF };
  assert.equal(staleReason(lock, opts), "");
  assert.throws(() => withLock(lock, () => 1, { ...opts, waitMs: 100 }), /another merge is still running/);
}

// (6) A normal withLock records its own start time in the sidecar while held,
// and both the lock dir and the sidecar are gone after release.
{
  const lock = path.join(root, "normal");
  const opts = { alive: () => true, startTime: () => 555, pid: SELF };
  withLock(lock, () => {
    const rec = fs.readFileSync(`${lock}.start`, "utf8").trim();
    assert.equal(rec, `${SELF} 555`, "sidecar records this holder's pid and start");
  }, opts);
  assert.equal(fs.existsSync(lock), false, "lock dir removed");
  assert.equal(fs.existsSync(`${lock}.start`), false, "start sidecar removed");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-mergelock.recycled: tests passed");
