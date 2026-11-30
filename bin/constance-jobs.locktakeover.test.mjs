// constance-jobs.locktakeover.test.mjs — principal-review-1.59 finding 2: a
// jobs.lock taken over as stale by a new owner must not be deleted by the old
// owner's cleanup, and the new owner's own release removes it.
//
// Two real processes are needed because ownership is the pid file's contents
// compared to process.pid. Owner A (this test process) is inside update()'s
// critical section when owner B (a child process) breaks A's lock as stale,
// acquires it and holds it. A's finally then runs while B still holds the
// lock: it must see B's pid and leave the lock alone; B's own release removes
// it.
//
// A live holder's lock only reads stale when its pid record is dead or
// unreadable (a live pid is never broken, however old the lock). So inside A's
// critical section the pid file is pointed at a dead pid — the same state a
// crashed-then-reused lock leaves — which is what lets B take it over.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openStore } from "./constance-jobs.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-locktakeover-"));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitFor = (file, what) => {
  const t = Date.now();
  while (!fs.existsSync(file)) {
    if (Date.now() - t > 30000) throw new Error(`${what} timed out`);
    sleepSync(50);
  }
};

const moduleUrl = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "constance-jobs.mjs")).href;

// Owner B: takes the store's lock (breaking A's stale-recorded one), holds it
// inside fn until the go file appears, then lets its own finally release it.
const bScript = `
import fs from "node:fs";
import { openStore } from ${JSON.stringify(moduleUrl)};
const store = openStore(process.env.B_DIR);
store.update((d) => {
  d.jobs.push({ id: "B", status: "running" });
  fs.writeFileSync(process.env.B_READY, "ready");
  const t = Date.now();
  while (!fs.existsSync(process.env.B_GO)) {
    if (Date.now() - t > 30000) throw new Error("B timed out waiting for go");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
});
fs.writeFileSync(process.env.B_DONE, "done");
`;

const lock = path.join(dir, "jobs.lock");
const readyFile = path.join(dir, "b-ready");
const goFile = path.join(dir, "b-go");
const doneFile = path.join(dir, "b-done");
// A pid that is certainly dead: a child that ran and exited.
const deadPid = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]).stdout.toString().trim();

let b = null;
try {
  const store = openStore(dir);
  store.update((d) => {
    d.goal = "A";
    // Point the lock's pid record at a dead pid so B reads it as stale.
    fs.writeFileSync(path.join(lock, "pid"), deadPid);
    b = spawn(process.execPath, ["--input-type=module", "-e", bScript], {
      env: { ...process.env, B_DIR: dir, B_READY: readyFile, B_GO: goFile, B_DONE: doneFile },
      stdio: ["ignore", "inherit", "inherit"],
    });
    waitFor(readyFile, "owner B taking the lock");
    // Returning here runs A's finally while B still holds the lock.
  });

  assert.ok(fs.existsSync(lock), "old owner A's cleanup must not remove B's fresh lock");
  assert.equal(fs.readFileSync(path.join(lock, "pid"), "utf8"), String(b.pid), "the lock now belongs to B");
  assert.ok(!fs.existsSync(doneFile), "B is still inside its critical section");

  fs.writeFileSync(goFile, "go");
  waitFor(doneFile, "owner B finishing");
  assert.ok(!fs.existsSync(lock), "B's own release removes the lock");
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes(".stale-")).length, 0, "no aside copy left");
  assert.ok(store.read().jobs.some((j) => j.id === "B"), "B's update was written");
  console.log("constance-jobs.locktakeover: ok");
} finally {
  if (b && b.exitCode === null && !fs.existsSync(doneFile)) b.kill("SIGKILL");
  fs.rmSync(dir, { recursive: true, force: true });
}
