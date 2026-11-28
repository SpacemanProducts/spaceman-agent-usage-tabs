// constance-driverloop.claim.test.mjs — job 828: afterGoal's repo-claim gate
// for a queued goal (constance-driverloop.mjs ~line 508 claimForGoal before
// beginGoal, ~line 422 releaseRepo with the driver pid at goal end, both only
// while a sibling instance state dir exists). Fixture state lives under a
// mktemp root (/var/tmp first, /tmp fallback); HOME/XDG_* are set before the
// imports so constance-ctx.mjs fixes its store dir there. afterGoal runs with
// stubbed hooks exactly like constance-driverloop.test.mjs — no agent or
// claude is launched, drive() never runs.
//
//   (a) sibling B holds a live claim  -> the queued goal stays at the top of
//       the queue, the queue is paused naming B, one needs-you log, tellOwner
//       once, beginGoal never called.
//   (b) no claim held                 -> the goal starts and the repo is
//       claimed under process.pid.
//   (c) goal end                      -> the claim is released (file gone).
//   (d) no sibling state dir          -> no claim is taken at all.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-dclaim-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const home = path.join(root, "home"), state = path.join(root, "state"), repo = path.join(root, "repo");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(repo);
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });
// A fresh data.json keeps freshData() from ever spawning the collector; no
// settings.json means practice mode, so afterGoal skips self-improvement,
// productivity records and the tidy-up queue.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { addGoal, removeGoal, readGoalQueue, resumeQueue } = await import("./constance-goalqueue.mjs");
const { claimRepo, releaseRepo, repoHolder, sharedDir } = await import("./constance-instances.mjs");
const { stateDir } = await import("./constance-jobs.mjs");

const shared = sharedDir(stateDir());
const sibB = path.join(tabs, "constance-b");   // instance B's state dir (instStateDir)
const claimsDir = path.join(shared, "repos");
const claimFiles = () => { try { return fs.readdirSync(claimsDir).filter((f) => f.endsWith(".json")); } catch { return []; } };

// A real git repo: claimRepo/repoKey resolve its common git dir.
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");

// One live sleeper plays sibling B's recorded pid and doubles as the goal-end
// full-suite marker's pid: alive(pid, "fullsuite") sees "fullsuite" in its
// cmdline, so afterGoal never spawns a real `fullsuite` child.
const sleeper = spawn(process.execPath, ["-e", "setTimeout(()=>{},120000)", "fullsuite"], { stdio: "ignore" });
try { fs.writeFileSync(path.join(store.dir, "fullsuite.json"), JSON.stringify({ pid: sleeper.pid }) + "\n"); } catch {}

const calls = { recordHistory: 0, told: [], begun: [], watched: 0 };
dl.bindDriverDeps({
  recordHistory: () => calls.recordHistory++,
  tellOwner: (...a) => calls.told.push(a),
  resolveDir: (d) => d,
  beginGoal: (text, dir, opts) => { calls.begun.push({ text, dir, opts }); return { busy: false }; },
  spawnWatcher: () => calls.watched++,
});
// An ended goal in this instance's store, shaped like a finished run.
const endGoal = (id) => store.update((s) => { s.goal = { id, status: "done", text: "1. finished", dir: repo, driverPid: process.pid }; s.jobs = []; });
const needsYou = () => store.readLog().filter((e) => e.kind === "needs-you");

try {
  // ---- (a) sibling B holds a live claim on the repo
  fs.mkdirSync(sibB, { recursive: true });
  claimRepo("B", repo, shared, { pid: sleeper.pid });
  addGoal(store.dir, { text: "queued goal one", dir: repo });
  const g2 = addGoal(store.dir, { text: "queued goal two", dir: repo });
  endGoal("gA");
  assert.equal(dl.afterGoal(), false, "a held repo claim must not start the queued goal");
  assert.equal(calls.begun.length, 0, "beginGoal never ran");
  let q = readGoalQueue(store.dir);
  assert.equal(q.goals.length, 2, "both queued goals are still there");
  assert.equal(q.goals[0].text, "queued goal one", "the blocked goal is back at the top");
  assert.equal(q.goals[1].text, "queued goal two");
  assert.match(q.paused, /Constance B/, "the queue pause names the holder");
  let ny = needsYou();
  assert.equal(ny.length, 1, "exactly one needs-you line");
  assert.match(ny[0].text, /Constance B/);
  assert.equal(calls.told.length, 1, "tellOwner called once");
  assert.equal(calls.told[0][0], "Constance needs you");
  assert.match(calls.told[0][1], /Constance B/);
  assert.deepEqual(repoHolder(repo, shared), { instance: "B", pid: sleeper.pid }, "B's claim is untouched");

  // ---- (b) no claim held: the goal starts and the repo is claimed under process.pid
  releaseRepo("B", repo, shared, { pid: sleeper.pid });
  resumeQueue(store.dir);
  endGoal("gB");
  assert.equal(dl.afterGoal(), true, "with the repo free the queued goal starts");
  assert.equal(calls.begun.length, 1);
  assert.equal(calls.begun[0].text, "queued goal one");
  assert.equal(calls.begun[0].dir, repo);
  assert.equal(calls.begun[0].opts.driverPid, process.pid);
  assert.deepEqual(repoHolder(repo, shared), { instance: "A", pid: process.pid }, "repo claimed for this instance under the driver pid");
  assert.equal(readGoalQueue(store.dir).goals.length, 1, "the second queued goal still waits");
  removeGoal(store.dir, g2.id);   // leave the queue empty for the goal-end check

  // ---- (c) at goal end the claim is released
  endGoal("gC");
  assert.equal(dl.afterGoal(), false, "empty queue: nothing else starts");
  assert.equal(repoHolder(repo, shared), null, "the claim is gone once the goal ends");
  assert.equal(claimFiles().length, 0, "no claim file left behind");

  // ---- (d) no sibling state dir: no claim is taken at all
  fs.rmSync(sibB, { recursive: true, force: true });
  addGoal(store.dir, { text: "queued goal three", dir: repo });
  endGoal("gD");
  assert.equal(dl.afterGoal(), true, "a lone instance still starts the queued goal");
  assert.equal(calls.begun.length, 2);
  assert.equal(calls.begun[1].text, "queued goal three");
  assert.equal(repoHolder(repo, shared), null, "no claim without a sibling state dir");
  assert.equal(claimFiles().length, 0);
  assert.equal(calls.told.length, 1, "still only the one owner notice from (a)");
} finally {
  try { sleeper.kill(); } catch {}
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-driverloop.claim.test.mjs: ok");
