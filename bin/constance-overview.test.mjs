// constance-overview: rows for the multi-instance dashboard, built pure from instance
// data or read() from each instance's jobs.json. Broken or missing files give idle
// rows, never a crash. Runs against a mktemp dir only, never the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copiesFor } from "./constance-ramp.mjs";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-overview-home-"));

const { overview, read } = await import("./constance-overview.mjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-overview-"));

// ---------------------------------------------------------------- overview()

const goal = {
  id: "g1", dir: "/home/u/projects/bulk-radar", status: "running", checked: { 1: "ok" },
  text: "Four improvements.\n1. Book page title.\n2. Top 10 pick.\n3. Trip mode savings.\n4. Rules file.",
};
const jobs = [
  { id: 1, goal: "g1", items: [1], status: "accepted", agent: "devin" },
  { id: 2, goal: "g1", items: [2], status: "running", agent: "devin" },
  { id: 3, goal: "g1", items: [3], status: "waiting", agent: "grok" },
  { id: 4, goal: "g1", items: [4], status: "running", agent: "codex" },
];

let o = overview({
  instances: [{ id: "A", dir: "/home/u/projects/bulk-radar", goal, jobs }],
  poolMax: 10, metricToday: 42,
});
assert.equal(o.rows.length, 1);
const r = o.rows[0];
assert.equal(r.id, "A");
assert.equal(r.state, "running");
assert.equal(r.folder, "bulk-radar (/home/u/projects/bulk-radar)");
assert.equal(r.goal, "Four improvements.");
assert.equal(r.itemsDone, "1 of 4");
assert.equal(r.currentItem.n, 2, "lowest open item with a running job");
assert.equal(r.currentItem.text, "Top 10 pick.");
assert.equal(r.devinsRunning, 1, "only devin agents count");
assert.equal(o.totalRunning, 1);
assert.equal(o.poolMax, 10);
assert.equal(o.metric, 42);

// currentItem falls back to the first open item when nothing is running on one.
const noRunning = jobs.map((j) => ({ ...j, status: j.status === "running" ? "waiting" : j.status }));
o = overview({ instances: [{ id: "A", goal, jobs: noRunning }] });
assert.equal(o.rows[0].currentItem.n, 2, "item 1 done; first open is 2");
assert.equal(o.rows[0].currentItem.state, "working");

// All items done -> currentItem null; goal clipped to 80 chars.
const doneJobs = jobs.map((j) => ({ ...j, status: "accepted" }));
o = overview({ instances: [{ id: "B", goal: { ...goal, checked: { 1: "ok", 2: "ok", 3: "ok", 4: "ok" }, text: "x".repeat(120) + "\n1. a\n2. b\n3. c\n4. d" }, jobs: doneJobs }] });
assert.equal(o.rows[0].itemsDone, "4 of 4");
assert.equal(o.rows[0].currentItem, null);
assert.equal(o.rows[0].goal.length, 80);
assert.ok(o.rows[0].goal.endsWith("…"));

// States and idle rows.
o = overview({
  instances: [
    { id: "A", goal: { ...goal, status: "paused" }, jobs: [] },
    { id: "B", goal: { ...goal, id: "g2", status: "done" }, jobs: [] },
    { id: "C", goal: null, jobs: [] },
    { id: "D", goal: { ...goal, id: "g3", status: "stopped" }, jobs: [] },
  ],
});
assert.deepEqual(o.rows.map((x) => x.state), ["paused", "done", "idle", "idle"]);
assert.equal(o.rows[2].folder, "");
assert.equal(o.rows[2].itemsDone, "0 of 0");
assert.equal(o.rows[2].currentItem, null);

// metric variants.
assert.equal(overview({ instances: [], metricToday: { pct: 67 } }).metric, 67);
assert.equal(overview({ instances: [], metricToday: { used: 3, limit: 4 } }).metric, 75);
assert.equal(overview({ instances: [], metricToday: null }).metric, "not available");
assert.equal(overview({ instances: [], metricToday: "junk" }).metric, "not available");
assert.equal(overview({}).poolMax, copiesFor("devin"));
assert.equal(overview({ instances: [], poolMax: 4 }).poolMax, 4);

// A goal given as plain text still parses items.
o = overview({ instances: [{ id: "E", goal: "Do the thing.\n1. first\n2. second", jobs: [] }] });
assert.equal(o.rows[0].itemsDone, "0 of 2");
assert.equal(o.rows[0].currentItem.n, 1);

// ---------------------------------------------------------------- read()

const stateA = tmp(), stateB = tmp(), stateMissing = path.join(tmp(), "nope");
fs.writeFileSync(path.join(stateA, "jobs.json"), JSON.stringify({
  goal, next: 5, jobs,
}));
fs.writeFileSync(path.join(stateB, "jobs.json"), "{not json");

o = read([{ id: "A", dir: stateA }, { id: "B", dir: stateB }, { id: "C", dir: stateMissing }]);
assert.equal(o.rows.length, 3);
assert.equal(o.rows[0].id, "A");
assert.equal(o.rows[0].state, "running");
assert.equal(o.rows[0].itemsDone, "1 of 4");
assert.equal(o.rows[0].folder, "bulk-radar (/home/u/projects/bulk-radar)", "the goal's dir is the folder");
assert.equal(o.rows[0].currentItem.n, 2);
assert.equal(o.rows[0].devinsRunning, 1);
assert.equal(o.rows[1].state, "idle", "broken jobs.json -> idle row");
assert.equal(o.rows[1].goal, "");
assert.equal(o.rows[2].state, "idle", "missing jobs.json -> idle row");
assert.equal(o.rows[2].itemsDone, "0 of 0");
assert.equal(o.totalRunning, 1);

// String entries and a projectDir override; opts pass through.
o = read([stateA], { poolMax: 3, metricToday: 10 });
assert.equal(o.rows[0].id, path.basename(stateA), "a bare path entry ids itself by basename");
assert.equal(o.poolMax, 3);
assert.equal(o.metric, 10);

// A goal-less jobs.json is idle but keeps its jobs' folder via projectDir.
const stateD = tmp();
fs.writeFileSync(path.join(stateD, "jobs.json"), JSON.stringify({ goal: null, jobs: [{ id: 1, status: "running", agent: "devin" }] }));
o = read([{ id: "D", dir: stateD, projectDir: "/srv/app" }]);
assert.equal(o.rows[0].state, "idle");
assert.equal(o.rows[0].folder, "app (/srv/app)");
assert.equal(o.rows[0].devinsRunning, 1, "running jobs still count without a goal");

// Malformed input never throws: empty args, non-array instances, junk entries.
assert.doesNotThrow(() => overview());
assert.doesNotThrow(() => overview({}));
assert.doesNotThrow(() => overview(null));
assert.doesNotThrow(() => overview(5));
assert.doesNotThrow(() => overview("x"));
assert.deepEqual(overview(null), overview());
assert.deepEqual(overview(5), overview());
assert.deepEqual(overview("x"), overview());
assert.doesNotThrow(() => overview({ instances: "nope", poolMax: "x" }));
assert.doesNotThrow(() => overview({ instances: [null, 42, "str", {}, { id: "Z", jobs: "bad", goal: 7 }] }));
const bad = overview({ instances: [null, { id: "Z", jobs: "bad" }] });
assert.equal(bad.rows.length, 2);
assert.equal(bad.rows[1].state, "idle");
assert.equal(bad.rows[1].devinsRunning, 0);
assert.equal(bad.poolMax, copiesFor("devin"), "a bad poolMax falls back to Devin's copy ceiling");
assert.doesNotThrow(() => read("not-an-array"));
assert.doesNotThrow(() => read([null, 42, "x"]));
assert.equal(read([null, 42, "x"]).rows.length, 3, "every entry yields a row");

console.log("constance-overview: ok");
