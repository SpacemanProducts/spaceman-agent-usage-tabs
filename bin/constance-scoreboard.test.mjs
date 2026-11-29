// Constance's scoreboard: RANGES/RANGE_LABELS, goal/today/week windows with
// injected tz, practice exclusion, accepted/sent-back counts, honest
// null-with-note metrics, per-agent+model rows ordered busiest first,
// totals counting each job once, and idleAgents reason/dedupe rules.
import assert from "node:assert/strict";
import {
  RANGES, RANGE_LABELS, rangeLabel, rangeStart, inRange, scoreboardJobs,
  scoreboard, idleAgents,
} from "./constance-scoreboard.mjs";

const H = 36e5, D = 864e5;
const job = (id, agent, extra = {}) => ({
  id, goal: "g1", agent,
  createdAt: 1000, startedAt: 2000, finishedAt: 62000,
  tokens: { n: 100 }, status: "accepted", ...extra,
});

// --- RANGES / labels -------------------------------------------------------
assert.deepEqual(RANGES, ["goal", "today", "week"]);
assert.deepEqual(RANGE_LABELS, { goal: "This goal", today: "Today", week: "This week" });
assert.equal(rangeLabel("today"), "Today");
assert.equal(rangeLabel("bogus"), "bogus");
assert.equal(rangeLabel(""), "");

// --- goal range ------------------------------------------------------------
{
  const jobs = [
    job(1, "devin"),                          // this goal
    job(2, "grok", { goal: "g2" }),           // other goal -> out
    job(3, "cursor", { goal: undefined }),    // no goal -> in
    job(4, "kimi", { summary: "(practice run g1)" }), // practice -> out
  ];
  const out = scoreboard(jobs, { range: "goal", goalId: "g1" });
  assert.equal(out.range, "goal");
  assert.equal(out.from, null);
  const agents = out.rows.filter((r) => r.model === null).map((r) => r.agent);
  assert.deepEqual(agents, ["cursor", "devin"], "only this-goal/no-goal jobs, no practice (name order on tie)");
  assert.equal(out.totals.jobs, 2, "totals count each in-range job once");
  // inRange directly: no-goal job belongs to every goal, other-goal does not.
  assert.ok(inRange({ goal: undefined }, { range: "goal", goalId: "g1" }));
  assert.ok(!inRange({ goal: "g2" }, { range: "goal", goalId: "g1" }));
}

// --- today -----------------------------------------------------------------
{
  // Sunday 2026-11-01 23:30 UTC.
  const now = Date.UTC(2026, 10, 1, 23, 30);
  const opts = { range: "today", now, tz: "UTC" };
  assert.equal(rangeStart("today", opts), Date.UTC(2026, 10, 1, 0, 0), "today = local midnight");
  const inToday = job(1, "devin", { finishedAt: Date.UTC(2026, 10, 1, 12, 0) });
  const edgeIn = job(2, "grok", { finishedAt: Date.UTC(2026, 10, 1, 0, 30) });
  const yesterday = job(3, "cursor", { finishedAt: Date.UTC(2026, 9, 31, 23, 59) });
  const picked = scoreboardJobs([inToday, edgeIn, yesterday], opts);
  assert.deepEqual(picked.map((j) => j.agent), ["devin", "grok"], "yesterday's job is out");
  // Same instant read in New York is still Nov 1 (19:30 EDT): same window end.
  const nyOpts = { range: "today", now, tz: "America/New_York" };
  assert.equal(rangeStart("today", nyOpts), Date.UTC(2026, 10, 1, 4, 0), "NY midnight = 04:00 UTC (EDT)");
}

// --- week ------------------------------------------------------------------
{
  // Sunday 2026-11-01 23:30 UTC: the week still ends at Monday 00:00, so a
  // Sunday job belongs to THIS week.
  const sunNow = Date.UTC(2026, 10, 1, 23, 30);
  const sunOpts = { range: "week", now: sunNow, tz: "UTC" };
  assert.equal(rangeStart("week", sunOpts), Date.UTC(2026, 9, 26, 0, 0), "week = Monday 00:00 UTC");
  const sundayJob = job(1, "devin", { finishedAt: Date.UTC(2026, 10, 1, 20, 0) });
  const lastSun = job(2, "grok", { finishedAt: Date.UTC(2026, 9, 25, 23, 0) });
  assert.deepEqual(
    scoreboardJobs([sundayJob, lastSun], sunOpts).map((j) => j.agent),
    ["devin"], "Sunday job in week only while now is still that week");

  // Monday 2026-11-02 00:10 UTC: a new week has begun; the Sunday job is out.
  const monOpts = { range: "week", now: Date.UTC(2026, 10, 2, 0, 10), tz: "UTC" };
  assert.equal(rangeStart("week", monOpts), Date.UTC(2026, 10, 2, 0, 0));
  assert.deepEqual(scoreboardJobs([sundayJob], monOpts), [], "last week's Sunday job excluded");

  // New York, same wall-clock moments: Sunday 23:30 EST = Nov 2 04:30 UTC.
  const nySun = { range: "week", now: Date.UTC(2026, 10, 2, 4, 30), tz: "America/New_York" };
  // Monday 00:10 EST Nov 2 = 05:10 UTC.
  const nyMon = { range: "week", now: Date.UTC(2026, 10, 2, 5, 10), tz: "America/New_York" };
  assert.equal(rangeStart("week", nySun), Date.UTC(2026, 9, 26, 4, 0), "NY week start: Mon Oct 26 00:00 EDT = 04:00 UTC");
  assert.equal(rangeStart("week", nyMon), Date.UTC(2026, 10, 2, 5, 0), "NY week start: Mon Nov 2 00:00 EST = 05:00 UTC");
  assert.ok(scoreboardJobs([sundayJob], nySun).length === 1, "Sunday job still in NY's current week");
  assert.deepEqual(scoreboardJobs([sundayJob], nyMon), [], "Sunday job out once NY week rolls over");
}

// --- DST week: 2026-11-01 is the US fall-back Sunday ------------------------
{
  // Sunday Nov 1 2026, noon New York (EST after the 02:00 fallback, UTC-5)
  // = 17:00 UTC — inside the week that spans the DST change.
  const opts = { range: "week", now: Date.UTC(2026, 10, 1, 17, 0), tz: "America/New_York" };
  assert.equal(rangeStart("week", opts), Date.UTC(2026, 9, 26, 4, 0), "week starts Mon Oct 26 00:00 EDT despite the Nov 1 fallback");
  const beforeMidnight = job(1, "devin", { finishedAt: Date.UTC(2026, 9, 26, 3, 59) }); // Sun Oct 25 23:59 EDT
  const afterMidnight = job(2, "grok", { finishedAt: Date.UTC(2026, 9, 26, 4, 1) });  // Mon Oct 26 00:01 EDT
  const dstSunday = job(3, "cursor", { finishedAt: Date.UTC(2026, 10, 1, 16, 0) });   // Nov 1 11:00 EST, the fallback day
  assert.deepEqual(scoreboardJobs([beforeMidnight, afterMidnight, dstSunday], opts).map((j) => j.agent), ["grok", "cursor"]);
}

// --- status counts ---------------------------------------------------------
{
  const jobs = [
    job(1, "devin", { status: "accepted" }),
    job(2, "devin", { status: "sent back" }),
    job(3, "devin", { status: "running" }),
    job(4, "grok", { status: "accepted" }),
  ];
  const out = scoreboard(jobs, { range: "goal", goalId: "g1" });
  const devin = out.rows.find((r) => r.agent === "devin" && r.model === null);
  assert.equal(devin.jobs, 3);
  assert.equal(devin.accepted, 1);
  assert.equal(devin.sentBack, 1, "other statuses count as jobs only");
  assert.equal(out.totals.accepted, 2);
  assert.equal(out.totals.sentBack, 1);
}

// --- honest metrics: null + note when any job lacks the field ---------------
{
  const jobs = [
    job(1, "devin", { tokens: { n: 500 } }),
    job(2, "devin", { tokens: undefined, startedAt: undefined, finishedAt: undefined, createdAt: undefined }),
  ];
  const out = scoreboard(jobs, { range: "goal", goalId: "g1" });
  const row = out.rows.find((r) => r.agent === "devin" && r.model === null);
  assert.equal(row.timeMs, null);
  assert.equal(row.tokens, null);
  assert.ok(row.notes.includes("timeMs not available for 1 job"), `notes: ${row.notes}`);
  assert.ok(row.notes.includes("tokens not available for 1 job"), `notes: ${row.notes}`);

  // All present -> real numbers, no notes.
  const full = scoreboard([job(3, "grok")], { range: "goal", goalId: "g1" });
  const grow = full.rows.find((r) => r.agent === "grok" && r.model === null);
  assert.equal(grow.timeMs, 60000);
  assert.equal(grow.tokens, 100);
  assert.deepEqual(grow.notes, []);

  // Plural note wording.
  const two = scoreboard([
    job(4, "kimi", { tokens: undefined, startedAt: undefined }),
    job(5, "kimi", { tokens: undefined, startedAt: undefined }),
  ], { range: "goal", goalId: "g1" });
  const krow = two.rows.find((r) => r.agent === "kimi" && r.model === null);
  assert.ok(krow.notes.includes("timeMs not available for 2 jobs"));
  assert.ok(krow.notes.includes("tokens not available for 2 jobs"));
}

// --- models ---------------------------------------------------------------
{
  const jobs = [
    job(1, "devin", { model: "opus" }),
    job(2, "devin", { model: "sonnet" }),
    job(3, "devin"), // no model -> "unknown" row + note
  ];
  const out = scoreboard(jobs, { range: "goal", goalId: "g1" });
  const devinRows = out.rows.filter((r) => r.agent === "devin");
  assert.equal(devinRows[0].model, null, "agent row first (all models)");
  assert.equal(devinRows[0].jobs, 3);
  assert.deepEqual(devinRows.slice(1).map((r) => r.model).sort(), ["opus", "sonnet", "unknown"]);
  const unk = devinRows.find((r) => r.model === "unknown");
  assert.ok(unk.notes.includes("model not available for 1 job"), `notes: ${unk.notes}`);
  assert.ok(!devinRows[0].notes.some((n) => n.startsWith("model")), "agent row has no model note");
}

// --- ordering --------------------------------------------------------------
{
  const jobs = [
    job(1, "grok", { model: "grok-4" }),
    job(2, "grok", { model: "grok-4" }),
    job(3, "grok", { model: "grok-3" }),
    job(4, "devin", { model: "opus" }),
    job(5, "cursor"),
  ];
  const out = scoreboard(jobs, { range: "goal", goalId: "g1" });
  // Busiest agent first; within a block: agent row then its model rows.
  assert.deepEqual(
    out.rows.map((r) => `${r.agent}:${r.model}`),
    ["grok:null", "grok:grok-4", "grok:grok-3", "cursor:null", "cursor:unknown", "devin:null", "devin:opus"],
  );
  // grok-4 has 2 jobs, grok-3 has 1 -> model rows busiest first.
  const grokModels = out.rows.filter((r) => r.agent === "grok" && r.model !== null);
  assert.deepEqual(grokModels.map((r) => r.model), ["grok-4", "grok-3"], "model rows busiest first");
  assert.equal(out.totals.jobs, 5, "totals count every job once, not per row");
}

// --- unknown range throws ---------------------------------------------------
assert.throws(() => scoreboard([], { range: "month" }), /unknown scoreboard range/);
assert.throws(() => scoreboardJobs([], { range: "month" }), /unknown scoreboard range/);
assert.equal(rangeStart("month", {}), null, "rangeStart itself has no window for unknown ranges");

// --- idleAgents -------------------------------------------------------------
{
  const jobs = [job(1, "devin")]; // devin ran; everyone else is idle
  const installed = ["grok", { id: "cursor" }, { agent: "kimi" }, "grok", ""];
  const out = idleAgents(installed, jobs, { grok: "free limit hit", cursor: "no headless" }, { range: "goal", goalId: "g1" });
  assert.deepEqual(out, [
    { agent: "grok", reason: "free limit hit" },
    { agent: "cursor", reason: "no headless" },
    { agent: "kimi", reason: "unknown" },
  ], "ids and {id}/{agent} objects, missing reason -> unknown, no duplicates, runner excluded");

  // Map reasons work too.
  const out2 = idleAgents(["grok"], jobs, new Map([["grok", "parked"]]), { range: "goal", goalId: "g1" });
  assert.deepEqual(out2, [{ agent: "grok", reason: "parked" }]);

  // Practice-only "runs" don't keep an agent busy.
  const out3 = idleAgents(["grok"], [job(2, "grok", { summary: "(practice run g1)" })], {}, { range: "goal", goalId: "g1" });
  assert.deepEqual(out3, [{ agent: "grok", reason: "unknown" }], "practice jobs don't count as ran");

  // A job outside the range doesn't keep the agent busy either.
  const old = job(3, "grok", { goal: "g9" });
  assert.deepEqual(idleAgents(["grok"], [old], {}, { range: "goal", goalId: "g1" }), [{ agent: "grok", reason: "unknown" }]);
}

console.log("constance-scoreboard.test.mjs: all assertions passed");
