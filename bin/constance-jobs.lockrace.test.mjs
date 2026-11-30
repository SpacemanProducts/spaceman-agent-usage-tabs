// constance-jobs.lockrace.test.mjs — jobs.lock is pid-owned: a live holder's
// lock is never broken however old, a dead holder's is, and a lock re-taken by
// someone else between the stale check and the break is put back, not removed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { openStore } from "./constance-jobs.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-lockrace-"));
try {
  const lock = path.join(dir, "jobs.lock");
  const store = openStore(dir);
  // A dead pid (a child that has exited and been reaped).
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]).stdout.toString();
  fs.mkdirSync(lock); fs.writeFileSync(path.join(lock, "pid"), dead);
  const t0 = Date.now();
  store.update((d) => { d.next = 7; });
  assert.ok(Date.now() - t0 < 2000, "a dead holder's lock is broken quickly");
  assert.equal(fs.existsSync(lock), false, "the lock is released after the update");
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes(".stale-")).length, 0, "no aside copy left");

  // A live holder (this process' parent) with an old mtime is left alone.
  fs.mkdirSync(lock); fs.writeFileSync(path.join(lock, "pid"), String(process.ppid || 1));
  const old = (Date.now() - 60000) / 1000; fs.utimesSync(lock, old, old);
  assert.throws(() => store.update(() => {}), /locked/, "a live holder's old lock is never broken");
  assert.equal(fs.readFileSync(path.join(lock, "pid"), "utf8"), String(process.ppid || 1), "its pid file is intact");
  fs.rmSync(lock, { recursive: true });

  // A fresh pid-less lock (an acquirer between mkdir and its pid write) is not stale.
  fs.mkdirSync(lock);
  assert.throws(() => store.update(() => {}), /locked/, "a fresh pid-less lock is waited on");
  fs.rmSync(lock, { recursive: true });
  console.log("constance-jobs.lockrace: ok");
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
