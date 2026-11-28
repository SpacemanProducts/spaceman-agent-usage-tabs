// constance-driverloop.selfimprove.test.mjs — the self-improvement wiring at
// the goal boundary (constance-driverloop.mjs afterGoal -> selfImproveTask,
// job 628; item 15). When a goal ends, afterGoal saves the self-improvement
// record once per goal: the ended goal's finished improve pass has its FIX
// lines harvested into improve-<goalId>.json and its productivity numbers
// into productivity-<goalId>.json, and the read-only pass prompt for the next
// goal is prepared (handSelfImprove only runs once a next goal begins). A goal
// that ends while practice mode is on saves neither file.
//
// Exercises the real afterGoal() on fixture state under a mktemp
// HOME/XDG_STATE_HOME (set before import: constance-ctx fixes its store dir at
// import time). bindDriverDeps fakes every hook; no agent or claude is ever
// launched — handSelfImprove's handOut only runs after a next goal begins,
// and with no running goal / no available agent it can only log a note.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Scratch root under /var/tmp (per the job brief), /tmp as fallback.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-dloop-si-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const home = path.join(root, "home"), state = path.join(root, "state"), proj = path.join(root, "proj");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(proj);
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
// A fresh data.json keeps freshData() from ever spawning the collector; an
// empty agents list keeps handOut's judged() from finding a worker, so the
// self-improvement pass can only ever be refused, never launched.
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
// Practice OFF for the main scenario; the practice scenario flips this file.
const settingsFile = path.join(tabs, "settings.json");
const setPractice = (on) => fs.writeFileSync(settingsFile, JSON.stringify({ constancePractice: on }));
setPractice(false);

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { productivityFile } = await import("./constance-productivity.mjs");
const { improveFile, readImprove } = await import("./constance-selfimprove.mjs");

const IMPROVE_TASK = "Read-only self-improvement pass near the end of a Constance goal. Change nothing: no edits, no files, no commits.";

// Every hook afterGoal() pulls from bindDriverDeps is faked. beginGoal does
// NOT touch the store (the real one would start the next goal), so the goal
// stays ended and handSelfImprove's handOut is refused — exactly the note
// path this test watches for.
let recorded = 0, told = 0, watchers = 0;
const begun = [];
dl.bindDriverDeps({
  recordHistory: () => recorded++,
  tellOwner: () => told++,
  resolveDir: (d) => d,
  beginGoal: (text, dir) => { begun.push({ text, dir }); return { busy: false }; },
  spawnWatcher: () => watchers++,
});

const goal = (id, extra = {}) => ({ id, status: "done", text: "1. a", checked: { 1: "done" },
  startedAt: 1000, finishedAt: 61000, ...extra });
const filesMatching = (re) => fs.readdirSync(store.dir).filter((f) => re.test(f));
const siNotes = () => store.readLog().filter((e) => e.kind === "note" && /Self-improvement/.test(e.text || "")).map((e) => e.text);

try {
  // ---- a finished goal with a finished improve pass: FIX lines are harvested
  // into improve-<goalId>.json and the productivity record is written once.
  const logFile = path.join(root, "improve-g1.log");
  fs.writeFileSync(logFile, "pass output\nFIX 3: devinTokens | more copies | run them in parallel\n");
  store.update((s) => {
    s.goal = goal("g1");
    s.jobs = [
      { id: 1, goal: "g1", agent: "devin", status: "accepted", files: [] },
      { id: 2, goal: "g1", agent: "devin", status: "finished", finishedAt: 60000,
        task: IMPROVE_TASK, summary: "FIX 1: jobsPerHour | double it | split the work\nFIX 2: jobsSentBack | halve it | smaller tasks",
        log: logFile },
      // An improve-prefixed job that never finished is not harvested.
      { id: 3, goal: "g1", agent: "devin", status: "running", task: IMPROVE_TASK },
      // Another goal's improve job is not this goal's.
      { id: 4, goal: "other", agent: "devin", status: "finished", finishedAt: 1, task: IMPROVE_TASK, summary: "FIX 1: x | y | z" },
    ];
  });
  assert.equal(dl.afterGoal(), false, "done goal, empty queue: nothing starts");

  const improvePath = improveFile(store.dir, "g1");
  assert.ok(fs.existsSync(improvePath), "improve-g1.json saved");
  assert.deepEqual(readImprove(store.dir, "g1"), [
    { n: 1, number: "jobsPerHour", gain: "double it", change: "split the work" },
    { n: 2, number: "jobsSentBack", gain: "halve it", change: "smaller tasks" },
    { n: 3, number: "devinTokens", gain: "more copies", change: "run them in parallel" },
  ], "FIX lines come from the summary and the log tail, capped at 3");
  const prod = JSON.parse(fs.readFileSync(productivityFile(store.dir, "g1"), "utf8"));
  assert.equal(prod.goalId, "g1", "productivity-g1.json is the ended goal's record");
  assert.equal(prod.durationMs, 60000, "duration is finishedAt - startedAt");
  assert.ok(siNotes().some((t) => /job 2's pass kept 3 fixes/.test(t)), "the harvest is logged");

  // Once per goal: a second afterGoal() for the same ended goal rewrites the
  // same files, never adds another.
  assert.equal(dl.afterGoal(), false);
  assert.deepEqual(filesMatching(/^improve-g1\.json$/), ["improve-g1.json"]);
  assert.deepEqual(filesMatching(/^productivity-g1\.json$/), ["productivity-g1.json"]);

  // ---- the pass prompt is prepared for the next goal: with a queued goal,
  // afterGoal starts it and handSelfImprove runs. The fake beginGoal leaves
  // the ended goal in place, so handOut is refused — but only because a
  // prompt existed to hand out (an empty one returns silently).
  const { addGoal, readGoalQueue } = await import("./constance-goalqueue.mjs");
  addGoal(store.dir, { text: "Next goal.", dir: proj });
  store.update((s) => {
    s.goal = goal("g2");
    s.jobs = [
      { id: 5, goal: "g2", agent: "devin", status: "accepted", files: [] },
      // The pass g1's end prepared was handed to g2 while it ran; its FIX
      // lines are harvested under g2's own id when g2 ends.
      { id: 6, goal: "g2", agent: "devin", status: "finished", finishedAt: 60000,
        task: IMPROVE_TASK, summary: "FIX 1: freeTokensPerPct | raise it | delegate more", log: "" },
    ];
  });
  assert.equal(dl.afterGoal(), true, "the queued goal starts");
  assert.equal(begun.length, 1);
  assert.equal(begun[0].text, "Next goal.");
  assert.equal(begun[0].dir, proj);
  assert.equal(watchers, 1, "spawnWatcher ran for the started goal");
  assert.ok(siNotes().some((t) => /Self-improvement pass not handed out/.test(t)),
    "the prepared pass prompt reached handSelfImprove (handOut refused it: no running goal)");
  assert.equal(readImprove(store.dir, "g2").length, 1, "g2's pass fixes are kept under g2");
  assert.ok(fs.existsSync(productivityFile(store.dir, "g2")), "g2's productivity record saved");
  assert.equal(readGoalQueue(store.dir).goals.length, 0, "the queue advanced");

  // ---- practice mode: a goal that ends while the dry run is on saves no
  // self-improvement record at all — no fixes file, no productivity file.
  setPractice(true);
  store.update((s) => {
    s.goal = goal("g3");
    s.jobs = [
      { id: 7, goal: "g3", agent: "devin", status: "finished", finishedAt: 60000,
        task: IMPROVE_TASK, summary: "FIX 1: jobsPerHour | x | y", log: "" },
    ];
  });
  dl.afterGoal();
  assert.equal(fs.existsSync(improveFile(store.dir, "g3")), false, "practice goal: no improve-g3.json");
  assert.equal(fs.existsSync(productivityFile(store.dir, "g3")), false, "practice goal: no productivity-g3.json");
} finally {
  setPractice(false);
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-driverloop.selfimprove.test.mjs: ok");
