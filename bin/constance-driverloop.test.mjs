// constance-driverloop.test.mjs — the driver loop split out of constance.mjs.
// Unit-tests the pure helpers (stepView, openWork, decideStep, reviewPacket —
// which is the only way to reach the unexported changedFiles) and the
// bindDriverDeps/afterGoal wiring, on fixture state under a mktemp
// XDG_STATE_HOME. drive() is never run and no agent or claude is launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

// Scratch root under /var/tmp (per the job brief), /tmp as fallback. Set
// HOME/XDG_STATE_HOME before importing: constance-ctx.mjs fixes its store
// dir and PATH at import time.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-dloop-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const home = path.join(root, "home"), state = path.join(root, "state"), repo = path.join(root, "repo");
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(repo);
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
// A fresh data.json keeps freshData() from ever spawning the collector.
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const dl = await import("./constance-driverloop.mjs");
const { store } = await import("./constance-ctx.mjs");
const { addGoal, readGoalQueue } = await import("./constance-goalqueue.mjs");
const { addTask } = await import("./constance-queue.mjs");

// A real git repo so reviewPacket's changedFiles has a commit to read.
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");
const sha = git("rev-parse", "HEAD").trim();

const goal = { id: "g1", status: "running", text: "Fix the bug.\n1. add a\n2. add b" };
const job = (o) => ({ id: 1, goal: "g1", agent: "devin", status: "running", files: ["a.txt"], ...o });

try {
  // ---- module shape
  for (const k of ["drive", "heartbeat", "afterGoal", "decideStep", "stepView", "openWork", "reviewPacket", "logStepTotals", "startSpareGoal", "morningReport", "bindDriverDeps"])
    assert.equal(typeof dl[k], "function", k + " is exported");
  // NOTE: changedFiles and ROLE are module-private (not exported); changedFiles
  // is exercised through reviewPacket below.

  // ---- bindDriverDeps + afterGoal on empty and finished goals
  let recorded = 0, told = 0;
  dl.bindDriverDeps({ recordHistory: () => recorded++, tellOwner: () => told++, resolveDir: (d) => d, beginGoal: () => ({ busy: false }), spawnWatcher: () => {} });
  assert.equal(dl.afterGoal(), false, "no goal: nothing to do");
  store.update((s) => { s.goal = { id: "g9", status: "done", text: "1. a\n2. b" }; s.jobs = []; });
  assert.equal(dl.afterGoal(), false, "done goal, empty queue: nothing starts");
  assert.equal(recorded, 1, "recordHistory hook ran once");
  assert.equal(told, 0, "no owner notice without a queue stop");
  store.update((s) => { s.goal = null; s.jobs = []; });

  // ---- afterGoal's tidy-up check (constance-tidyup.mjs, wired in job 482)
  // Practice off so the tidy-up block runs; settings.json sits next to data.json.
  // constanceMaxCopies pins Devin's copy limit to 10 for the decideStep
  // copy-slot checks below (CAPS.devin.copies is 20; the test fills all slots).
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceMaxCopies: 10 }));
  const begun = [];
  dl.bindDriverDeps({ recordHistory: () => recorded++, tellOwner: () => told++, resolveDir: (d) => d,
    beginGoal: (text, dir) => { begun.push({ text, dir }); return { busy: false }; }, spawnWatcher: () => {} });
  const tidyNotes = () => store.readLog().filter((e) => e.kind === "note" && /Tidy-up/.test(e.text || "")).map((e) => e.text);

  // A clean goal (every checklist item done) queues nothing and starts nothing.
  store.update((s) => { s.goal = { id: "gC", status: "done", dir: repo, text: "1. Run the final tests\n2. Update the changelog", checked: { 1: "done", 2: "done" } }; s.jobs = []; });
  assert.equal(dl.afterGoal(), false, "clean goal: nothing starts");
  assert.equal(begun.length, 0);
  assert.equal(readGoalQueue(store.dir).goals.length, 0, "clean goal: goal queue stays empty");
  assert.equal(tidyNotes().length, 0, "clean goal: no tidy-up note");
  // An open item that is real work is not tidy-up either.
  store.update((s) => { s.goal = { id: "gW", status: "done", dir: repo, text: "1. Implement the parser\n2. Run the final tests" }; s.jobs = []; });
  assert.equal(dl.afterGoal(), false);
  assert.equal(readGoalQueue(store.dir).goals.length, 0, "real work open: nothing queued");
  assert.equal(tidyNotes().length, 0, "real work open: no tidy-up note");

  // Open tidy-up items are queued as a follow-up goal before the end bookkeeping.
  addGoal(store.dir, { text: "Already queued goal.", dir: repo });
  store.update((s) => { s.goal = { id: "gT", status: "done", dir: repo,
    text: "Ship it.\n1. Implement the parser\n2. Run the final tests\n3. Update the changelog", checked: { 1: "ok" } };
    s.jobs = [{ id: 11, goal: "gT", agent: "devin", status: "accepted", items: [1], files: [] }]; });
  assert.equal(dl.afterGoal(), true, "the pre-queued goal starts after the tidy-up check");
  assert.equal(begun.length, 1);
  assert.equal(begun[0].text, "Already queued goal.");
  assert.equal(begun[0].dir, repo);
  const queued = readGoalQueue(store.dir).goals;
  assert.equal(queued.length, 1, "the tidy-up goal waits behind the queued one");
  assert.ok(queued[0].text.startsWith("Tidy-up left over:"), queued[0].text);
  assert.ok(queued[0].text.includes("Run the final tests") && queued[0].text.includes("Update the changelog"));
  assert.equal(queued[0].dir, repo);
  assert.equal(tidyNotes().length, 1);
  assert.match(tidyNotes()[0], /Tidy-up: 2 open items queued as a follow-up goal/);
  store.update((s) => { s.goal = null; s.jobs = []; });

  // ---- stepView
  let v = dl.stepView({ goal, jobs: [] });
  assert.deepEqual(v.reviewable, []); assert.deepEqual(v.inFlight, []);
  assert.equal(v.openItems.length, 2); assert.equal(v.items.length, 2);
  assert.equal(v.mark, "0/0/0/0");
  v = dl.stepView({ goal, jobs: [job({ status: "running" })] });
  assert.equal(v.inFlight.length, 1); assert.equal(v.reviewable.length, 0);
  v = dl.stepView({ goal, jobs: [job({ status: "finished", finishedAt: 5 })] });
  assert.equal(v.reviewable.length, 1); assert.equal(v.reviewable[0].id, 1);
  // A just-finished job is still settling: in her hands, not reviewable.
  v = dl.stepView({ goal, jobs: [job({ status: "finished", finishedAt: 5, settling: Date.now() })] });
  assert.equal(v.reviewable.length, 0); assert.equal(v.inFlight.length, 1);
  // A self-merged job waits for her confirming review.
  v = dl.stepView({ goal, jobs: [job({ status: "merged", finishedAt: 5 })] });
  assert.equal(v.reviewable.length, 1);
  // Jobs from another goal are ignored.
  v = dl.stepView({ goal, jobs: [job({ goal: "other", status: "running" })] });
  assert.equal(v.inFlight.length, 0);
  // Malformed-but-object jobs never throw.
  assert.doesNotThrow(() => dl.stepView({ goal, jobs: [{}, { status: "bogus", files: null, items: "x" }] }));
  v = dl.stepView({ goal: null, jobs: [] });
  assert.deepEqual(v.openItems, []);

  // ---- openWork
  assert.equal(dl.openWork({}), "");
  assert.equal(dl.openWork({ goal: null, jobs: [] }), "");
  const s1 = { goal, jobs: [job({ id: 5, status: "running" })] };
  assert.equal(dl.openWork(s1), "items 1, 2 are still open and jobs 5 are open");
  // A merged job alone leaves the item open; her tick closes it.
  const one = { id: "g2", text: "just this", status: "running" };
  const merged = [{ id: 1, goal: "g2", status: "accepted" }];
  assert.equal(dl.openWork({ goal: one, jobs: merged }), "items 1 are still open");
  assert.equal(dl.openWork({ goal: { ...one, checked: { 1: "ok" } }, jobs: merged }), "");
  assert.doesNotThrow(() => dl.openWork({ goal: { id: "g3" }, jobs: [{}] }));

  // ---- decideStep (pure nextStep over the view)
  assert.equal(dl.decideStep({ goal, jobs: [] }).action, "plan");
  const dRev = dl.decideStep({ goal, jobs: [job({ status: "finished", finishedAt: 5 })] });
  assert.equal(dRev.action, "review"); assert.deepEqual(dRev.jobs, [1]);
  assert.equal(dl.decideStep({ goal, jobs: [job({ status: "running" })] }).action, "wait");
  // Malformed goal/handoff shapes still produce a step decision.
  assert.equal(typeof dl.decideStep({ goal: { id: "g4", text: "", handoff: { steps: [null, "x", { kind: "plan" }] } }, jobs: [] }).action, "string");
  assert.doesNotThrow(() => dl.decideStep({ goal: { id: "g5", nudges: "x", items: "bad" }, jobs: [{ status: "odd" }] }));

  // ---- decideStep's in-flight planning (freeSlots/readyTasks/planning)
  // Scoped to the goal's project dir: copy slots and the ready queue only
  // count for g.dir. Devin's copy cap is pinned to 10 by constanceMaxCopies
  // in the fake settings.json written above.
  const proj = path.join(root, "proj"); fs.mkdirSync(proj);
  addTask(proj, { task: "queued one", files: ["q1.txt"], goal: "gS" }, store.dir);
  addTask(proj, { task: "queued two", files: ["q2.txt"], goal: "gS" }, store.dir);
  const gS = { ...goal, id: "gS", dir: proj };
  const copyJob = (n) => job({ id: 100 + n, goal: "gS", agent: "devin", dir: proj, copy: n, status: "running", files: [`w${n}.txt`] });
  // A running job, free Devin slots, a ready queue under 15 and open items: plan.
  assert.equal(dl.decideStep({ goal: gS, jobs: [copyJob(1)] }).action, "plan");
  // All ten copy slots held (the pinned limit): no room to plan into, so wait.
  assert.equal(dl.decideStep({ goal: gS, jobs: Array.from({ length: 10 }, (_, i) => copyJob(i + 1)) }).action, "wait");
  // A live planning brain already owns the decision: not plan. Its pid is a
  // real process whose cmdline names the brain's cli ("grok").
  const brain = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "grok"], { stdio: "ignore" });
  try {
    // alive() reads /proc/<pid>/cmdline, which stays empty until the child
    // finishes exec — poll for it (up to ~3 s) before decideStep looks at
    // brainPid, and fail loudly if the fake CLI never shows up in cmdline.
    const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const deadline = Date.now() + 3000;
    let ready = false;
    while (Date.now() < deadline) {
      let cmd = "";
      try { cmd = fs.readFileSync(`/proc/${brain.pid}/cmdline`, "utf8"); } catch {}
      if (cmd.includes("grok")) { ready = true; break; }
      nap(20);
    }
    assert.ok(ready, "fake brain's /proc cmdline never named grok");
    assert.notEqual(dl.decideStep({ goal: { ...gS, brainId: "grok", brainPid: brain.pid }, jobs: [copyJob(1)] }).action, "plan");
  } finally { try { brain.kill(); } catch {} }
  // A goal with no project dir keeps the old rule: jobs in flight mean wait.
  assert.equal(dl.decideStep({ goal, jobs: [job({ id: 9, status: "running" })] }).action, "wait");

  // ---- reviewPacket exercises changedFiles against a real repo
  const earlier = { id: 6, agent: "grok", goal: "g1", dir: repo, commit: sha, status: "finished", finishedAt: 3 };
  const later = { id: 8, agent: "devin", goal: "g1", dir: repo, commit: sha, status: "finished", finishedAt: 9 };
  const next = { id: 7, agent: "devin", goal: "g1", dir: repo, commit: sha, files: ["a.txt"], task: "t", summary: "did it", status: "finished", finishedAt: 5, log: path.join(root, "none.log") };
  const pkt = dl.reviewPacket(next, { goal, jobs: [earlier, later] });
  assert.deepEqual(pkt.changedFiles, ["a.txt"]);
  assert.equal(pkt.checkAgainst.length, 1);
  assert.equal(pkt.checkAgainst[0].id, 6);
  assert.ok(pkt.checkAgainst[0].shared.includes("a.txt"));
  assert.equal(pkt.logTail, "", "missing log reads as empty");
  // Bad commits and a missing dir give no files, never a throw.
  for (const bad of [{ commit: "zzz" }, { commit: "" }, { commit: null }, { dir: path.join(root, "nope") }]) {
    const p = dl.reviewPacket({ ...next, ...bad }, { goal, jobs: [] });
    assert.deepEqual(p.changedFiles, []);
  }
  assert.doesNotThrow(() => dl.reviewPacket({}, { goal, jobs: [] }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-driverloop.test.mjs: ok");
