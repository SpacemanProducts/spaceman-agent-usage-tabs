// Concurrent landings queue on the state-dir landing lock
// (constance-autolandrun.mjs withLandingQueue, wired into landCopy as
// deps.landingLock): whole runLanding calls — affected tests included — run
// one at a time across processes, so one landing's merges can't keep moving
// the branch under the next's retests ("branch kept moving during landing").
// A stale lock (dead holder pid) is taken over, and the lock is gone once the
// last landing finishes. Scratch dirs only, under mkdtemp — never the real
// home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-landing-queue-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
process.env.CONSTANCE_LAND_RETRY_MS = "0"; // no real back-off waits here

const autolandrun = await import("./constance-autolandrun.mjs");
const { runLanding, withLandingQueue } = autolandrun;
const { withLock } = await import("./constance-mergelock.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A scratch "repo": affectedTests only scans it, and every dep that would
// touch git is injected, so an empty dir with one fake test file is enough.
const repo = path.join(root, "repo");
fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
fs.writeFileSync(path.join(repo, "bin", "foo.test.mjs"), "// fake test\n");

const landingLock = path.join(root, "state-dir", "landing.lock");
const mergeLock = path.join(root, "state-dir", "merge.lock");
fs.mkdirSync(path.dirname(landingLock), { recursive: true });

// Ten landings at once against one shared repo head: every merge advances it,
// and a rebase reports "moved" whenever the head advanced since that branch
// last rebased — the same signal runLanding retries on. The suite sleeps so
// without the queue the runSuite calls overlap; with it they must not.
const N = 10;
let head = 0;
const bases = new Map();   // worktree -> head the branch is currently rebased onto
let active = 0, maxActive = 0;
const deps = {
  settings: {},
  landingLock,
  landingLockPollMs: 5,
  runSuite: async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await sleep(40);
    active--;
    return { ran: 1, passed: 1, failed: [] };
  },
  // The real merge lock, so the rebase+merge critical section is genuinely
  // serialized the way landCopy's withMergeLock serializes it.
  withMergeLock: (fn) => withLock(mergeLock, fn, { waitMs: 60 * 1000, pollMs: 5 }),
  rebase: ({ worktree }) => {
    if (!bases.has(worktree)) bases.set(worktree, head);
    const moved = bases.get(worktree) !== head;
    bases.set(worktree, head);
    return { ok: true, moved };
  },
  selfMergeBranch: () => { head++; return { ok: true, commit: `merge-${head}` }; },
  repoHead: () => `head-${head}`,
};

try {
  const results = await Promise.all(Array.from({ length: N }, (_, i) => runLanding({
    dir: repo,
    worktree: path.join(root, `wt-${i}`),
    branch: `constance/job-${i + 1}`,
    guardChecked: true,
    diffInsideFiles: true,
    changedPaths: ["bin/foo.test.mjs"],
  }, deps)));

  const keptMoving = results.filter((r) => (r.reason || "").includes("kept moving"));
  assert.equal(keptMoving.length, 0,
    `${keptMoving.length} landings were refused "branch kept moving": ${keptMoving.map((r) => r.reason).join(" | ")}`);
  assert.deepEqual(results.map((r) => r.status), Array(N).fill("merged"),
    `statuses: ${results.map((r) => `${r.status}${r.reason ? ` (${r.reason})` : ""}`).join(", ")}`);
  assert.equal(head, N, "every landing merged exactly once");
  assert.equal(maxActive, 1,
    `landings were not serialized: up to ${maxActive} runSuite calls overlapped`);
  assert.equal(fs.existsSync(landingLock), false, "the landing lock is released when the queue drains");

  // Stale-lock recovery: a lock dir whose owner pid is gone is taken over, so
  // a crashed holder's landing never wedges the queue.
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  const deadPid = child.pid;
  fs.mkdirSync(landingLock, { recursive: true });
  fs.writeFileSync(path.join(landingLock, "owner"), String(deadPid));
  let ran = false;
  await withLandingQueue(landingLock, async () => { ran = true; }, { pollMs: 5 });
  assert.equal(ran, true, "a dead holder's lock was taken over");
  assert.equal(fs.existsSync(landingLock), false, "the taken-over lock is released too");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.queue: tests passed");
