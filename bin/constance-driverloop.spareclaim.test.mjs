// constance-driverloop.spareclaim.test.mjs — job 835: startSpareGoal's
// repo-claim gate (constance-driverloop.mjs ~line 559 claimForGoal before
// beginGoal, only while a sibling instance state dir exists). A spare goal is
// optional, so a refused claim skips it with one calm note — no owner notice,
// no queue pause — unlike the queued-goal path in
// constance-driverloop.claim.test.mjs. Fixture state lives under a mktemp
// root (/var/tmp first, /tmp fallback); HOME/XDG_* are set before the imports
// so constance-ctx.mjs fixes its store dir there. startSpareGoal runs with
// stubbed hooks — no agent or claude is launched, drive() never runs.
//
//   (a) sibling B holds a live claim -> startSpareGoal returns false,
//       beginGoal never runs, exactly one 'note' log line says
//       "Use it or lose it: not started" naming B, no needs-you log, the
//       queue is not paused.
//   (b) no claim held               -> the spare goal starts and the repo is
//       claimed under process.pid.
//   (c) no sibling state dir        -> the goal still starts and no claim
//       file is written at all.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-dspare-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const home = path.join(root, "home"), state = path.join(root, "state"), repo = path.join(root, "repo");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(repo);
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { readGoalQueue } = await import("./constance-goalqueue.mjs");
const { claimRepo, releaseRepo, repoHolder, sharedDir } = await import("./constance-instances.mjs");
const { stateDir } = await import("./constance-jobs.mjs");

const shared = sharedDir(stateDir());
const sibB = path.join(tabs, "constance-b");   // instance B's state dir (instStateDir)
const claimsDir = path.join(shared, "repos");
const claimFiles = () => { try { return fs.readdirSync(claimsDir).filter((f) => f.endsWith(".json")); } catch { return []; } };

// A real git repo: claimRepo/repoKey resolve its common git dir, and the
// spare planner reads this project's backlog from .constance/backlog.md.
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
fs.writeFileSync(path.join(repo, ".constance", "backlog.md"), "# Backlog\n- [ ] task: tidy the fixture's small leftover\n");

// data.json: one worker (grok — no keyring, sandboxable) under its limits
// with a Session window resetting in 30 min, so spareWindows offers room that
// would be lost and planSpare picks the backlog item for it. generatedAt is
// fresh so freshData() never spawns the collector, and no settings.json means
// use-it-or-lose-it stays on.
const now = Date.now();
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({
  generatedAt: now,
  agents: [{
    id: "grok", name: "Grok",
    limits: [{ title: "Session", percent: 0.2, resetsAt: new Date(now + 30 * 60e3).toISOString() }],
  }],
}));

// One live sleeper plays sibling B's recorded pid: pidAlive() sees it, so B's
// claim counts as held.
const sleeper = spawn(process.execPath, ["-e", "setTimeout(()=>{},120000)"], { stdio: "ignore" });

const calls = { begun: [], watched: 0, told: [] };
dl.bindDriverDeps({
  recordHistory: () => {},
  tellOwner: (...a) => calls.told.push(a),
  resolveDir: (d) => d,
  beginGoal: (text, dir, opts) => { calls.begun.push({ text, dir, opts }); return { busy: false }; },
  spawnWatcher: () => calls.watched++,
});
const log = () => store.readLog();
const notes = (frag) => log().filter((e) => e.kind === "note" && e.text.includes(frag));
const needsYou = () => log().filter((e) => e.kind === "needs-you");

try {
  // ---- (a) sibling B holds a live claim on the repo
  fs.mkdirSync(sibB, { recursive: true });
  claimRepo("B", repo, shared, { pid: sleeper.pid });
  assert.equal(dl.startSpareGoal({ dir: repo }), false, "a held repo claim must not start the spare goal");
  assert.equal(calls.begun.length, 0, "beginGoal never ran");
  const refused = notes("Use it or lose it: not started");
  assert.equal(refused.length, 1, "exactly one refusal note");
  assert.match(refused[0].text, /Constance B/, "the note names the holder");
  assert.equal(needsYou().length, 0, "no needs-you log for an optional spare goal");
  assert.equal(calls.told.length, 0, "tellOwner never ran");
  assert.equal(readGoalQueue(store.dir).paused, "", "the queue is not paused");
  assert.deepEqual(repoHolder(repo, shared), { instance: "B", pid: sleeper.pid }, "B's claim is untouched");

  // ---- (b) no claim held: the goal starts and the repo is claimed under process.pid
  releaseRepo("B", repo, shared, { pid: sleeper.pid });
  assert.equal(dl.startSpareGoal({ dir: repo }), true, "with the repo free the spare goal starts");
  assert.equal(calls.begun.length, 1);
  assert.equal(calls.begun[0].dir, repo);
  assert.equal(calls.begun[0].opts.fromSpare, true);
  assert.equal(calls.begun[0].opts.driverPid, process.pid);
  assert.match(calls.begun[0].text, /Use it or lose it/);
  assert.match(calls.begun[0].text, /backlog #1/);
  assert.deepEqual(repoHolder(repo, shared), { instance: "A", pid: process.pid }, "repo claimed for this instance under the driver pid");
  assert.equal(notes("Use it or lose it: started a backlog goal").length, 1);
  assert.equal(needsYou().length, 0);

  // ---- (c) no sibling state dir: the goal starts and no claim file is written
  releaseRepo("A", repo, shared, { pid: process.pid });
  // spare.json remembers the window already spent in (b); drop it so the
  // planner offers the same room again for this check.
  fs.rmSync(path.join(store.dir, "spare.json"), { force: true });
  fs.rmSync(sibB, { recursive: true, force: true });
  assert.equal(dl.startSpareGoal({ dir: repo }), true, "a lone instance still starts the spare goal");
  assert.equal(calls.begun.length, 2);
  assert.equal(calls.begun[1].opts.fromSpare, true);
  assert.equal(repoHolder(repo, shared), null, "no claim without a sibling state dir");
  assert.equal(claimFiles().length, 0, "no claim file written");
  assert.equal(needsYou().length, 0);
} finally {
  try { sleeper.kill(); } catch {}
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-driverloop.spareclaim.test.mjs: ok");
