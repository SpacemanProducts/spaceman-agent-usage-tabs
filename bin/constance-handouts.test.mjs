// constance-handouts.test.mjs — the handout/slot code split out of
// constance.mjs: the pure path helpers, copy claiming and machine-room checks
// on fake stores, the stale-task expiry and refill bookkeeping under a scratch
// state dir, and fillSlots/refillQueue with an empty store in practice mode —
// nothing ever launches a real agent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { addTask, pendingTasks } from "./constance-queue.mjs";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-handouts-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
process.env.CONSTANCE_PROC = path.join(root, "no-such-proc"); // unreadable machine
// Practice mode on, and a fresh empty data.json so freshData() never runs the
// collector: every agent judges unavailable and nothing can launch.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true }));
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

try {
  const H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  for (const f of ["handOut", "launchJob", "delegate", "fillSlots", "refillQueue", "releaseHeld", "autoRetry", "claimCopy", "copyRoom", "cleanupRejected", "expireStale", "markRefillTaken", "isProtectedPath", "excludeDoneFiles", "normRel"]) {
    assert.equal(typeof H[f], "function", f + " is exported");
  }

  // Pure helpers.
  assert.equal(H.normRel("./src/x/"), "src/x");
  assert.equal(H.normRel("plain.txt"), "plain.txt");
  for (const p of [".git", ".git/config", ".constance", ".constance/rules.md"]) assert.ok(H.isProtectedPath(p), p);
  for (const p of [".gitignore", "src/x.mjs", "a/.git/b"]) assert.ok(!H.isProtectedPath(p), p + " is not protected");

  // excludeDoneFiles appends .constance/ to the repo's info/exclude, once.
  execFileSync("git", ["init", "-q"], { cwd: proj });
  H.excludeDoneFiles(proj); H.excludeDoneFiles(proj);
  const excl = fs.readFileSync(path.join(proj, ".git/info/exclude"), "utf8");
  assert.equal(excl.split("\n").filter((l) => l === ".constance/").length, 1, "one .constance/ line");

  // claimCopy picks the lowest free copy number; a free --prefer wins.
  const D = "/p", agent = "devin";
  const free = { jobs: [] };
  assert.equal(H.claimCopy(free, agent, D, 10), 1);
  const used = { jobs: [{ agent, dir: D, copy: 1, status: "running", startedAt: Date.now() }] };
  assert.equal(H.claimCopy(used, agent, D, 10), 2);
  assert.equal(H.claimCopy(used, agent, D, 10, 1), 2, "a used preferred number is skipped");
  assert.equal(H.claimCopy(used, agent, D, 10, 7), 7, "a free preferred number is taken");
  assert.equal(H.claimCopy(used, agent, D, 1), 0, "at the cap nothing is free");

  // copyRoom on fake stores and machine readings (gap is 0 in tests).
  const machine = { memTotal: 32 * 1024 ** 3, memAvailable: 20 * 1024 ** 3 };
  const low = { ...machine, memAvailable: 1024 ** 3 };
  assert.equal(H.copyRoom({ jobs: [] }, agent, machine).ok, true);
  assert.equal(H.copyRoom(used, agent, machine).ok, true, "one running copy, plenty of memory");
  assert.equal(H.copyRoom(used, agent, low).ok, false, "low memory holds the copy");
  assert.equal(H.copyRoom({ jobs: [] }, agent, null).ok, true, "first copy needs no reading");
  assert.equal(H.copyRoom(used, agent, null).ok, false, "unreadable machine holds later copies");

  // Backlog + queue under the scratch state dir: expireStale retires another
  // goal's pending tasks; refillQueue pulls open backlog items into the queue
  // and remembers the link in refills.json; markRefillTaken closes it.
  fs.mkdirSync(path.join(proj, ".constance"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".constance/backlog.md"), "- [ ] task: write tests for x\n- [ ] bug: fix y\n");
  const tOld = addTask(proj, { task: "old goal task", goal: "old" }, store.dir);
  const tNew = addTask(proj, { task: "this goal task", goal: "g1" }, store.dir);
  H.expireStale(proj, "g1");
  assert.deepEqual(pendingTasks(proj, store.dir).map((t) => t.id), [tNew.id], "the old goal's task expired");
  assert.equal(tOld.status, "pending", "the object itself is unchanged");

  H.refillQueue(proj, { freeSlots: 3, busyFiles: [], goal: "g1" });
  const queued = pendingTasks(proj, store.dir, "g1").filter((t) => t.id !== tNew.id);
  assert.deepEqual(queued.map((t) => t.task), ["write tests for x", "fix y"], "both open backlog items were queued in kind order");
  const refills = JSON.parse(fs.readFileSync(path.join(store.dir, "refills.json"), "utf8"));
  assert.equal(refills[proj][String(queued[0].id)], 1, "each queue task remembers its backlog item");
  assert.equal(refills[proj][String(queued[1].id)], 2);

  H.markRefillTaken(proj, queued[1].id, 88);
  assert.equal(JSON.parse(fs.readFileSync(path.join(store.dir, "refills.json"), "utf8"))[proj][String(queued[0].id)], 1, "only the taken refill link is consumed");
  assert.match(fs.readFileSync(path.join(proj, ".constance/backlog.md"), "utf8"), /\(job 88\)/, "the backlog item is tagged with the job");

  // Empty store: fillSlots returns at once, refillQueue finds nothing open.
  H.fillSlots();
  H.refillQueue(proj, { freeSlots: 5, busyFiles: [], goal: "g1" });
  assert.equal(store.read().jobs.length, 0, "nothing launched");

  // A running goal and an agent-named queued task: the handoff is refused
  // (no agent is available in the fake data), logged once, and still nothing
  // launches — practice mode would only log the prompt anyway.
  addTask(proj, { task: "agent task", agent: "grok", goal: "g1" }, store.dir);
  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running" }; });
  H.fillSlots();
  assert.equal(store.read().jobs.length, 0, "a refused handout launches nothing");
  assert.ok(store.readLog().some((l) => /stays queued/.test(l.text || "")), "the refusal is logged");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts: tests passed");
