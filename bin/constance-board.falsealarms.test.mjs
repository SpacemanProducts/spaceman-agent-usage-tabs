// Stuck false alarms on the job board: 'stuck' log.jsonl entries for the
// goal's jobs that no later 'takeover' entry resolved, counted once per job
// (the rule bin/constance-prodreport.mjs uses for its report). meters()
// carries the count through to the panel. Missing or malformed input is 0,
// never a throw.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const mktemp = (prefix) => {
  try { return fs.mkdtempSync(path.join("/var/tmp", prefix)); } catch { return fs.mkdtempSync(path.join("/tmp", prefix)); }
};
const home = mktemp("constance-falsealarms-home-");
const state = mktemp("constance-falsealarms-state-");
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;

const { stuckFalseAlarms, meters } = await import("./constance-board.mjs");

const goal = { id: "g1", status: "running" };
const jobs = [
  { id: 1, goal: "g1", agent: "devin", status: "running" },
  { id: 2, goal: "g1", agent: "grok", status: "running" },
  { id: 3, goal: "other", agent: "grok", status: "running" },
];

// No goal, no jobs or no log: 0, and broken input never throws.
assert.equal(stuckFalseAlarms({}), 0);
assert.equal(stuckFalseAlarms({ goal, jobs }), 0, "missing log counts as none");
assert.equal(stuckFalseAlarms({ goal, jobs, log: null }), 0);
assert.equal(stuckFalseAlarms({ goal, jobs, log: "not json\n{broken" }), 0, "malformed JSONL lines are skipped");

// One stuck job of this goal that was never taken over counts once, however
// many 'stuck' lines it logged; other goals' jobs are ignored.
const logOne = [
  { kind: "stuck", job: 1 },
  { kind: "stuck", job: 1 },
  { kind: "stuck", job: 3 },
];
assert.equal(stuckFalseAlarms({ goal, jobs, log: logOne }), 1);

// A 'takeover' for the same job after the flag resolves it: no alarm.
assert.equal(stuckFalseAlarms({ goal, jobs, log: [
  { kind: "stuck", job: 2 },
  { kind: "takeover", job: 2 },
] }), 0, "a stuck job later taken over is not a false alarm");
assert.equal(stuckFalseAlarms({ goal, jobs, log: [
  { kind: "takeover", job: 1 },
  { kind: "stuck", job: 1 },
] }), 1, "a stuck flag after the takeover is still unresolved");

// Raw JSONL text works the same, with malformed lines skipped.
const raw = [
  "not json at all",
  "",
  '{"kind":"stuck","job":1,"at":1}',
  "{broken json",
  '{"kind":"stuck","job":2,"at":2}',
  '{"kind":"takeover","job":2,"at":3}',
].join("\n");
assert.equal(stuckFalseAlarms({ goal, jobs, log: raw }), 1);

// meters() carries the same number for the panel.
assert.equal(meters({ goal, jobs, log: logOne }).stuckFalseAlarms, 1);
assert.equal(meters({ goal, jobs }).stuckFalseAlarms, 0);

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(state, { recursive: true, force: true });
console.log("constance-board.falsealarms: ok");
