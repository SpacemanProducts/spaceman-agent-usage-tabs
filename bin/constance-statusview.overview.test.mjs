// constance-statusview.mjs overview: statusPayload()'s multi-instance rows with
// all three instances live. With a mktemp HOME + XDG_STATE_HOME, the base
// constance dir (instance A) and the constance-b/constance-c siblings each
// hold a jobs.json with a running goal and running Devin copies. The overview
// must list one row per instance — folder, "N of M" checklist progress,
// devinsRunning — sum totalRunning across them, keep the shared Devin pool at
// its limit of 10, and report metric "not available" while the instance has no
// metric.jsonl samples. Fake HOME + XDG_STATE_HOME only; the real home is
// untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then /run,
// then ~/.cache, then os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-overview-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-overview-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
const { INSTANCES, stateDir: instStateDir } = await import("./constance-instances.mjs");
const DIRS = Object.fromEntries(INSTANCES.map((id) => [id, instStateDir(id, store.dir)]));

// One jobs.json per instance: a running goal with two checklist items and
// running Devin copies tagged to them. A/B/C differ in how many items are
// done and how many Devins run, so the summed row is distinguishable.
const proj = (name) => path.join(root, "proj", name);
const SEED = {
  A: {
    goal: { id: "g-a", dir: proj("alpha"), status: "running", text: "Alpha sweep.\n1. Collect.\n2. Report.", checked: { 1: "ok" } },
    jobs: [
      { id: 1, goal: "g-a", items: [1], status: "accepted", agent: "devin", dir: proj("alpha"), files: [] },
      { id: 2, goal: "g-a", items: [2], status: "running", agent: "devin", dir: proj("alpha"), files: [], copy: true },
    ],
  },
  B: {
    goal: { id: "g-b", dir: proj("beta"), status: "running", text: "Beta fixes.\n1. Repro.\n2. Patch." },
    jobs: [
      { id: 1, goal: "g-b", items: [1], status: "running", agent: "devin", dir: proj("beta"), files: [], copy: true },
      { id: 2, goal: "g-b", items: [2], status: "running", agent: "devin", dir: proj("beta"), files: [], copy: true },
    ],
  },
  C: {
    goal: { id: "g-c", dir: proj("gamma"), status: "running", text: "Gamma docs.\n1. Draft.\n2. Polish.", checked: { 1: "ok" } },
    jobs: [
      { id: 1, goal: "g-c", items: [1], status: "accepted", agent: "devin", dir: proj("gamma"), files: [] },
      { id: 2, goal: "g-c", items: [2], status: "running", agent: "devin", dir: proj("gamma"), files: [], copy: true },
      { id: 3, goal: "g-c", items: [2], status: "waiting", agent: "grok", dir: proj("gamma"), files: [] },
    ],
  },
};
const EXPECT = {
  A: { itemsDone: "1 of 2", devinsRunning: 1 },
  B: { itemsDone: "0 of 2", devinsRunning: 2 },
  C: { itemsDone: "1 of 2", devinsRunning: 1 },
};

for (const id of INSTANCES) {
  fs.mkdirSync(DIRS[id], { recursive: true });
  const s = SEED[id];
  fs.writeFileSync(path.join(DIRS[id], "jobs.json"), JSON.stringify({
    goal: s.goal, jobs: s.jobs, next: s.jobs.length + 1, guards: {},
  }) + "\n");
}
// The goal dirs the rows display; they only need to exist for queue/backlog reads.
for (const id of INSTANCES) fs.mkdirSync(SEED[id].goal.dir, { recursive: true });

// keepTokens would otherwise start a detached folder-usage scan (A has running
// jobs); a fresh refreshedAt keeps the records "recent" so nothing spawns.
fs.writeFileSync(path.join(path.dirname(store.dir), "folder-usage.json"),
  JSON.stringify({ records: [], refreshedAt: Date.now() }));

V.bindStatusDeps({
  sweep() {}, fillSlots() {},
  copiesView: () => [{ agent: "devin", limit: 10, running: 0, held: 0, heldReason: "" }],
});

const p = V.statusPayload();
const o = p.overview;
assert.ok(o && Array.isArray(o.rows), "statusPayload carries an overview");
assert.deepEqual(o.rows.map((r) => r.id), ["A", "B", "C"], "one row per instance, in A/B/C order");
for (const r of o.rows) {
  const e = EXPECT[r.id];
  assert.equal(r.state, "running", `${r.id} goal is running`);
  assert.equal(r.folder, `${path.basename(SEED[r.id].goal.dir)} (${SEED[r.id].goal.dir})`, `${r.id} folder`);
  assert.equal(r.goal, SEED[r.id].goal.text.split("\n")[0], `${r.id} goal line`);
  assert.equal(r.itemsDone, e.itemsDone, `${r.id} itemsDone`);
  assert.equal(r.devinsRunning, e.devinsRunning, `${r.id} devinsRunning`);
}
assert.equal(o.totalRunning, 4, "running Devins summed across instances");
assert.equal(o.poolMax, 10, "shared Devin pool limit");
assert.equal(o.metric, "not available", "no metric.jsonl samples -> not available");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.overview: tests passed");
