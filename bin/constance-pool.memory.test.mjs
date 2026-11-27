// Tests for the memoryOk gate in bin/constance-pool.mjs driven through its
// `proc` override: a fake /proc (loadavg + meminfo) under a mktemp dir proves
// the free-memory floor is max(2 GiB, 10% of MemTotal) and that a malformed
// meminfo fails closed once a session is running. Fake HOME/XDG_STATE_HOME
// are set before the module loads; everything lives in mktemp dirs, never
// the real home or /proc.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let BASE = "/var/tmp";
try { fs.mkdirSync(path.join(BASE, ".probe"), { recursive: true }); fs.rmdirSync(path.join(BASE, ".probe")); }
catch { BASE = os.tmpdir(); }
const tmp = fs.mkdtempSync(path.join(BASE, "pool-memory-"));
const fakeHome = path.join(tmp, "home");
const fakeState = path.join(tmp, "state");
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(fakeState, { recursive: true });
const saved = {};
for (const k of ["HOME", "XDG_STATE_HOME"]) {
  saved[k] = process.env[k];
  process.env[k] = k === "HOME" ? fakeHome : fakeState;
}

const { memoryOk, acquire, POOL_FILE } = await import("./constance-pool.mjs");

const G = 1024 ** 3;
const KIB = 1024;
const NOW = 1_700_000_000_000;
const poolDir = () => fs.mkdtempSync(path.join(tmp, "pool-"));

// A fake /proc: `mem` is { totalKib, availKib } or raw meminfo text.
const fakeProc = (mem) => {
  const dir = fs.mkdtempSync(path.join(tmp, "proc-"));
  fs.writeFileSync(path.join(dir, "loadavg"), "0.10 0.20 0.30 1/99 4242\n");
  const text = typeof mem === "string"
    ? mem
    : `MemTotal:       ${Math.round(mem.totalKib)} kB\nMemAvailable:   ${Math.round(mem.availKib)} kB\n`;
  fs.writeFileSync(path.join(dir, "meminfo"), text);
  return dir;
};

// ---- admits above the floor ---------------------------------------------------

{
  // 32 GiB total -> 10% is 3.2 GiB, above the 2 GiB floor; 8 GiB free admits.
  const proc = fakeProc({ totalKib: 32 * G / KIB, availKib: 8 * G / KIB });
  const r = memoryOk(poolDir(), { proc, now: NOW, gapMs: 0 });
  assert.deepEqual(r, { ok: true, reason: "" });
}

{
  // 8 GiB total -> 10% is 0.8 GiB, so the 2 GiB floor rules; 3 GiB free admits.
  const proc = fakeProc({ totalKib: 8 * G / KIB, availKib: 3 * G / KIB });
  const r = memoryOk(poolDir(), { proc, now: NOW, gapMs: 0 });
  assert.deepEqual(r, { ok: true, reason: "" });
}

// ---- refuses below max(2 GiB, 10%) --------------------------------------------

{
  // 32 GiB total -> floor 3.2 GiB; 3 GiB free refuses.
  const proc = fakeProc({ totalKib: 32 * G / KIB, availKib: 3 * G / KIB });
  const r = memoryOk(poolDir(), { proc, now: NOW, gapMs: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /low memory: 3\.0 GiB free \(starts at 3\.2 GiB\)/);
}

{
  // 8 GiB total -> floor is the 2 GiB minimum; 1.5 GiB free refuses.
  const proc = fakeProc({ totalKib: 8 * G / KIB, availKib: 1.5 * G / KIB });
  const r = memoryOk(poolDir(), { proc, now: NOW, gapMs: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /low memory: 1\.5 GiB free \(starts at 2\.0 GiB\)/);
}

// ---- malformed meminfo fails closed --------------------------------------------

{
  // With a live session in the pool an unreadable machine must not start
  // another copy.
  const dir = poolDir();
  acquire(dir, { instance: "A", jobId: "s1", pid: process.pid, now: NOW });
  const garbage = fakeProc("this is not meminfo\nMemTotal: soon\n");
  const r = memoryOk(dir, { proc: garbage, now: NOW + 60_000, gapMs: 0 });
  assert.equal(r.ok, false, "garbage meminfo + running session -> hold");
  assert.match(r.reason, /can't read/);
}

{
  // A proc dir with no meminfo at all reads the same way.
  const dir = poolDir();
  acquire(dir, { instance: "A", jobId: "s1", pid: process.pid, now: NOW });
  const dir2 = fs.mkdtempSync(path.join(tmp, "proc-empty-"));
  fs.writeFileSync(path.join(dir2, "loadavg"), "0.10 0.20 0.30 1/99 4242\n");
  const r = memoryOk(dir, { proc: dir2, now: NOW + 60_000, gapMs: 0 });
  assert.equal(r.ok, false, "missing meminfo + running session -> hold");
  assert.match(r.reason, /can't read/);
}

for (const k of ["HOME", "XDG_STATE_HOME"]) {
  if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log("constance-pool.memory: ok");
