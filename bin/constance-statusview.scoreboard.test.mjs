// constance-statusview.mjs scoreboard: boardView's `scoreboard` field comes
// from scoreboardView(s) -> {ranges:[{range,label,from,rows,totals}]} for
// goal/today/week, or {ranges:[],error} on failure. scoreboardView is private,
// so it is reached through statusPayload() with bound hooks — the same fake
// state setup as constance-statusview.test.mjs. mktemp fake HOME only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then /run,
// then ~/.cache, then os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-scoreboard-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-scoreboard-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });
fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
const { RANGES, RANGE_LABELS } = await import("./constance-scoreboard.mjs");

V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => ({ fake: true }) });

const writeJobs = (d) => fs.writeFileSync(store.file, JSON.stringify(d));

// The scoreboard may be {ranges:[...]} or, on failure, {ranges:[],error}.
// Either is acceptable; a throw is not. Returns the ranges array.
const scoreboardOf = () => {
  const p = V.statusPayload();
  const sb = p.board && p.board.scoreboard;
  assert.ok(sb && typeof sb === "object", "board.scoreboard missing");
  if (Array.isArray(sb.ranges) && sb.ranges.length === 0) {
    assert.equal(typeof sb.error, "string", "empty ranges must carry an error string");
    return [];
  }
  assert.ok(!sb.error, `unexpected scoreboard error: ${sb.error}`);
  return sb.ranges;
};

// ---- empty state: three ranges in order, labels from RANGE_LABELS
writeJobs({ goal: null, jobs: [] });
{
  const ranges = scoreboardOf();
  assert.deepEqual(ranges.map((r) => r.range), ["goal", "today", "week"], "range order is goal,today,week");
  assert.deepEqual(RANGES, ["goal", "today", "week"]);
  for (const r of ranges) {
    assert.equal(r.label, RANGE_LABELS[r.range], `label for ${r.range}`);
    assert.ok("from" in r, `${r.range} has from`);
    assert.ok(Array.isArray(r.rows), `${r.range} rows is an array`);
    assert.ok(r.totals && typeof r.totals === "object", `${r.range} has totals`);
    assert.equal(r.totals.jobs, 0, `${r.range} empty -> 0 jobs`);
  }
}

// ---- with jobs: every range tallies the goal's jobs
const now = Date.now();
writeJobs({
  goal: { id: "g1", text: "1. do it", status: "running", dir: path.join(root, "proj"), startedAt: now - 120e3 },
  jobs: [
    { id: 1, goal: "g1", agent: "devin", status: "accepted", task: "a", files: ["a.js"], items: [1],
      startedAt: now - 60e3, finishedAt: now - 30e3, tokens: { n: 12000 } },
    { id: 2, goal: "g1", agent: "grok", status: "running", task: "b", files: ["b.js"], items: [2],
      startedAt: now - 10e3, tokens: { n: 3000 } },
    { id: 3, goal: "g1", agent: "grok", status: "finished", model: "grok-4", task: "c",
      startedAt: now - 50e3, finishedAt: now - 40e3, tokens: { n: 5000 } },
  ],
  next: 4,
});
fs.mkdirSync(path.join(root, "proj"), { recursive: true });
{
  const ranges = scoreboardOf();
  assert.equal(ranges.length, 3, "still three ranges with jobs");
  assert.deepEqual(ranges.map((r) => r.range), ["goal", "today", "week"]);
  for (const r of ranges) {
    assert.equal(r.label, RANGE_LABELS[r.range]);
    assert.equal(r.totals.jobs, 3, `${r.range}: all three jobs are in range`);
    assert.equal(r.totals.accepted, 1, `${r.range}: one accepted`);
    assert.equal(r.totals.tokens, 20000, `${r.range}: token total`);
    assert.ok(r.rows.some((row) => row.agent === "devin" && row.model === null && row.jobs === 1),
      `${r.range}: devin all-models row`);
    assert.ok(r.rows.some((row) => row.agent === "grok" && row.jobs === 2),
      `${r.range}: grok all-models row`);
  }
  const goal = ranges.find((r) => r.range === "goal");
  assert.equal(goal.from, null, "goal range has no clock start");
  const grokModel = goal.rows.find((row) => row.agent === "grok" && row.model === "grok-4");
  assert.ok(grokModel, "per-model grok-4 row present");
  assert.equal(grokModel.jobs, 1);
}

// ---- malformed jobs.json: never a throw, always a valid shape
// Non-array jobs is the required malformed case. (A jobs array holding null
// entries is cleaned by the store but crashes constance-overview.mjs's own
// reader — a separate pre-existing issue, not the scoreboard's.)
for (const bad of [
  { goal: "junk", jobs: "not-an-array" },
  { goal: null, jobs: 42 },
]) {
  writeJobs(bad);
  let ranges;
  assert.doesNotThrow(() => { ranges = scoreboardOf(); }, `scoreboard survived ${JSON.stringify(bad).slice(0, 40)}`);
  assert.ok(Array.isArray(ranges), "scoreboardOf returned ranges");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.scoreboard: tests passed");
