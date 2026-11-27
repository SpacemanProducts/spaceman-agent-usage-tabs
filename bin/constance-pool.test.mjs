// Tests for bin/constance-pool.mjs: slot acquire/release under the shared
// lock, dead-pid pruning, the 30-way child-process race, nextInstance
// ordering, planningAllowed thresholds and the pool-wide memoryOk gate.
// Everything lives in mktemp dirs with a fake HOME; clocks and /proc are
// injected, never the real home.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { acquire, release, nextInstance, planningAllowed, memoryOk, MAX_COPIES, PLANNING_STOP, POOL_FILE } from "./constance-pool.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pool-test-"));
const fakeHome = path.join(tmp, "home");
fs.mkdirSync(fakeHome);
const realHome = process.env.HOME;
process.env.HOME = fakeHome;
const G = 1024 ** 3;
const NOW = 1_700_000_000_000;
const poolDir = () => fs.mkdtempSync(path.join(tmp, "pool-"));
const slots = (dir) => JSON.parse(fs.readFileSync(path.join(dir, POOL_FILE), "utf8")).slots;

// ---- nextInstance -----------------------------------------------------------

assert.equal(nextInstance([]), null, "nobody ready -> null");
assert.equal(nextInstance([{ instance: "A", ready: 0, running: 0 }]), null, "no ready work -> null");
assert.equal(nextInstance(null), null);
assert.equal(nextInstance([{ instance: "A", ready: 2, running: 5 }]), "A", "only ready instance wins");
// Fewest running first among the ready.
assert.equal(nextInstance([
  { instance: "A", ready: 1, running: 3 },
  { instance: "B", ready: 1, running: 1 },
  { instance: "C", ready: 1, running: 2 },
]), "B");
// Ties go A, then B, then C — regardless of input order.
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 0 },
  { instance: "A", ready: 1, running: 0 },
]), "A");
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 0 },
]), "B");
assert.equal(nextInstance([
  { instance: "C", ready: 1, running: 0 },
  { instance: "B", ready: 1, running: 5 },
]), "C", "running count beats letter order");
assert.equal(nextInstance([{ instance: "A", ready: 1 }, { instance: "B", ready: 1 }]), "A", "missing running counts as 0");
assert.equal(nextInstance([{ instance: "Z", ready: 1, running: 0 }, { instance: "A", ready: 1, running: 0 }]), "A", "known letters before unknown");

// ---- planningAllowed ----------------------------------------------------------

assert.deepEqual(PLANNING_STOP, { A: 90, B: 75, C: 80 });
assert.equal(MAX_COPIES, 10);
assert.equal(planningAllowed("A", 89), true);
assert.equal(planningAllowed("A", 90), false, "A keeps the 90% pause");
assert.equal(planningAllowed("A", 100), false);
assert.equal(planningAllowed("B", 74), true);
assert.equal(planningAllowed("B", 75), false, "B stops planning first");
assert.equal(planningAllowed("B", 90), false);
assert.equal(planningAllowed("C", 79), true);
assert.equal(planningAllowed("C", 80), false);
assert.equal(planningAllowed("C", 74), true, "C outlasts B");
assert.equal(planningAllowed("Z", 89), true, "unknown instance gets A's line");
assert.equal(planningAllowed("Z", 95), false);
assert.equal(planningAllowed("A", NaN), true, "no reading -> allowed");
assert.equal(planningAllowed("A", undefined), true);

// ---- acquire / release ---------------------------------------------------------

{
  const dir = poolDir();
  const r1 = acquire(dir, { instance: "A", jobId: "j1", pid: process.pid, now: NOW });
  assert.deepEqual(r1, { ok: true, running: 1 });
  // Idempotent-ish: a second acquire for the same jobId just refreshes it.
  assert.equal(acquire(dir, { instance: "B", jobId: "j1", pid: process.pid, now: NOW }).ok, true);
  assert.equal(slots(dir).j1.instance, "B");
  // Fill to the cap, then the pool reports full with the live count.
  for (let i = 2; i <= MAX_COPIES; i++) {
    assert.equal(acquire(dir, { instance: "A", jobId: `j${i}`, pid: process.pid, now: NOW }).ok, true);
  }
  const full = acquire(dir, { instance: "C", jobId: "jx", pid: process.pid, now: NOW });
  assert.equal(full.ok, false);
  assert.equal(full.reason, "pool full");
  assert.equal(full.running, MAX_COPIES);
  // constanceMaxCopies lowers the cap the same way.
  assert.equal(acquire(dir, { instance: "A", jobId: "jy", pid: process.pid, max: 3, now: NOW }).reason, "pool full");
  assert.equal(release(dir, "j2"), true);
  assert.equal(release(dir, "j2"), false, "releasing twice reports false");
  assert.equal(acquire(dir, { instance: "C", jobId: "jx", pid: process.pid, now: NOW }).ok, true, "a freed slot is takeable");
  assert.equal(Object.keys(slots(dir)).length, MAX_COPIES);
  assert.throws(() => acquire(dir, { instance: "A", pid: process.pid }), /jobId/, "jobId is required");
  assert.throws(() => acquire(dir, { instance: "A", jobId: "jz", pid: -1 }), /pid/, "pid must be positive");
  assert.throws(() => acquire("", { instance: "A", jobId: "jz" }), /shared/, "shared dir is required");
}

// ---- dead pids are pruned ------------------------------------------------------

{
  const dir = poolDir();
  // A pid that is certainly gone: spawn a child that exits immediately.
  const dead = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" }).pid;
  assert.ok(Number.isInteger(dead) && dead > 0);
  acquire(dir, { instance: "A", jobId: "dead", pid: dead, now: NOW });
  acquire(dir, { instance: "A", jobId: "live", pid: process.pid, now: NOW });
  // The next acquire prunes the corpse: only the live slot counts.
  const r = acquire(dir, { instance: "B", jobId: "b2", pid: process.pid, max: 2, now: NOW });
  assert.equal(r.ok, true, "dead holder's slot was pruned");
  assert.equal(r.running, 2);
  assert.equal(slots(dir).dead, undefined, "corpse removed from the file");
  // release also sweeps corpses.
  acquire(dir, { instance: "A", jobId: "dead2", pid: dead, now: NOW });
  release(dir, "live");
  assert.equal(slots(dir).dead2, undefined);
}

// ---- the 30-way race -------------------------------------------------------------

{
  const dir = poolDir();
  const moduleUrl = pathToFileURL(path.resolve("bin/constance-pool.mjs")).href;
  const childSrc = `import { acquire } from ${JSON.stringify(moduleUrl)};
    const r = acquire(process.env.POOL_DIR, { instance: "A", jobId: process.env.JOB_ID, pid: process.pid });
    console.log(r.ok ? "OK " + r.running : "FULL " + r.running);
    if (r.ok) setInterval(() => {}, 1000);`;
  const children = [];
  const exited = [];
  for (let i = 0; i < 30; i++) {
    const c = spawn(process.execPath, ["--input-type=module", "-e", childSrc], {
      env: { ...process.env, POOL_DIR: dir, JOB_ID: `race-${i}` },
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(c);
    exited.push(new Promise((r) => c.on("exit", r)));
  }
  // Every child prints exactly one line; winners then stay alive, losers
  // exit. Resolve on 30 lines, not on exits.
  const lines = await new Promise((resolve, reject) => {
    const out = [];
    const timer = setTimeout(() => reject(new Error(`race children hung after ${out.length} lines`)), 25000);
    for (const c of children) {
      c.stdout.on("data", (d) => {
        out.push(...String(d).trim().split("\n").filter(Boolean));
        if (out.length >= 30) { clearTimeout(timer); resolve(out); }
      });
      c.on("error", reject);
    }
  }).catch((e) => { for (const c of children) c.kill(); throw e; });
  const oks = lines.filter((l) => l.startsWith("OK")).length;
  const fulls = lines.filter((l) => l.startsWith("FULL")).length;
  assert.equal(lines.length, 30, `every child answered once (got ${lines.length}: ${lines.join(",")})`);
  assert.equal(oks, MAX_COPIES, `exactly ${MAX_COPIES} acquires won`);
  assert.equal(fulls, 30 - MAX_COPIES);
  // While the winners live, the file shows exactly the cap — never more.
  assert.equal(Object.keys(slots(dir)).length, MAX_COPIES);
  // Kill the winners; their pids die and the next acquire sweeps them.
  for (const c of children) c.kill();
  await Promise.all(exited);
  // Give the kernel a moment, then the pool must be takeable again.
  const after = acquire(dir, { instance: "A", jobId: "after", pid: process.pid });
  assert.equal(after.ok, true, "dead racers' slots were pruned");
  assert.equal(after.running, 1);
}

// ---- memoryOk --------------------------------------------------------------------

{
  const dir = poolDir();
  const calm = { load1: 1, cpus: 8, memTotal: 32 * G, memAvailable: 20 * G };
  const r1 = memoryOk(dir, { machine: calm, now: NOW, gapMs: 0 });
  assert.deepEqual(r1, { ok: true, reason: "" });
  // The start was stamped: a second start inside the gap is held pool-wide,
  // whichever instance asks.
  const r2 = memoryOk(dir, { machine: calm, now: NOW + 1000, gapMs: 5000 });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /spacing copy starts/);
  const r3 = memoryOk(dir, { machine: calm, now: NOW + 6000, gapMs: 5000 });
  assert.equal(r3.ok, true, "after the gap a new start is allowed");
  // Low memory fails closed with the ramp's floor: max(2 GiB, 10% of 32 GiB).
  const low = memoryOk(dir, { machine: { ...calm, memAvailable: 3 * G }, now: NOW + 12000, gapMs: 5000 });
  assert.equal(low.ok, false);
  assert.match(low.reason, /low memory: 3\.0 GiB free \(starts at 3\.2 GiB\)/);
  // Unreadable machine: with no live slots the first pool start still runs
  // (the ramp's first-copy rule); the spacing still applies pool-wide.
  const fresh = poolDir();
  assert.equal(memoryOk(fresh, { machine: null, now: NOW, gapMs: 0 }).ok, true);
  const held = memoryOk(fresh, { machine: null, now: NOW + 1000, gapMs: 5000 });
  assert.equal(held.ok, false);
  assert.match(held.reason, /spacing copy starts/);
  // A live slot counts toward `running`: unreadable machine + one running
  // session holds the next start even in a fresh gap.
  const busy = poolDir();
  acquire(busy, { instance: "A", jobId: "s1", pid: process.pid, now: NOW });
  const held2 = memoryOk(busy, { machine: null, now: NOW + 60000, gapMs: 0 });
  assert.equal(held2.ok, false, "one running session + unreadable machine -> hold");
  assert.match(held2.reason, /can't read/);
  // The real /proc reads on this machine.
  assert.equal(typeof memoryOk(poolDir(), { now: NOW, gapMs: 0 }).ok, "boolean");
}

process.env.HOME = realHome;
console.log("constance-pool: ok");
