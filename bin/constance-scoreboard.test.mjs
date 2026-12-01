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

// --- clock ranges count the outcomes log and rebuilt jobs --------------------
// beginGoal deletes a finished goal's jobs from jobs.json; the outcomes log
// (constance-outcomes.mjs) keeps them countable for Today/This week. These
// tests run against a mktemp fake HOME so the real state dir is never touched.
{
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { recordOutcomes } = await import("./constance-outcomes.mjs");
  const { stateDir } = await import("./constance-jobs.mjs");

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sb-home-"));
  const prevEnv = { HOME: process.env.HOME, XDG: process.env.XDG_STATE_HOME, INST: process.env.CONSTANCE_INSTANCE };
  process.env.HOME = home;
  delete process.env.XDG_STATE_HOME;
  delete process.env.CONSTANCE_INSTANCE;
  try {
    const dir = stateDir();
    // Saturday 2026-11-28 12:00 UTC; the week started Monday Nov 23.
    const weekOpts = { range: "week", now: Date.UTC(2026, 10, 28, 12, 0), tz: "UTC" };

    // Goal g1 ended mid-week; beginGoal's recordOutcomes call logged its jobs.
    const g1 = [
      job(11, "devin", { goal: "g1", model: "opus", status: "accepted",
        startedAt: Date.UTC(2026, 10, 25, 10), finishedAt: Date.UTC(2026, 10, 25, 11), tokens: { n: 700 } }),
      job(12, "grok", { goal: "g1", status: "sent back",
        startedAt: Date.UTC(2026, 10, 26, 10), finishedAt: Date.UTC(2026, 10, 26, 10, 30), tokens: { n: 50 } }),
    ];
    assert.equal(recordOutcomes(dir, g1, { id: "g1", status: "done" }).added, 2);

    // Goal g2 is current: jobs.json holds only its jobs (g1's are gone).
    const g2 = [
      job(21, "cursor", { goal: "g2",
        startedAt: Date.UTC(2026, 10, 27, 9), finishedAt: Date.UTC(2026, 10, 27, 10), tokens: { n: 300 } }),
    ];
    const out = scoreboard(g2, weekOpts);
    assert.equal(out.totals.jobs, 3, "This week counts g1's logged outcomes plus g2's live jobs");
    assert.equal(out.totals.accepted, 2);
    assert.equal(out.totals.sentBack, 1);
    assert.equal(out.totals.tokens, 1050, "tokens add up across goals");
    const devin = out.rows.find((r) => r.agent === "devin" && r.model === null);
    assert.equal(devin.jobs, 1);
    assert.equal(devin.tokens, 700);
    const grok = out.rows.find((r) => r.agent === "grok" && r.model === null);
    assert.equal(grok.sentBack, 1);
    const opus = out.rows.find((r) => r.agent === "devin" && r.model === "opus");
    assert.ok(opus, "per-model row survives from the outcome line");

    // This goal still only sees g2's jobs — the log never leaks into it.
    const goalOut = scoreboard(g2, { range: "goal", goalId: "g2" });
    assert.equal(goalOut.totals.jobs, 1);

    // Dedupe by id: an outcome line for a job still in jobs.json counts once.
    recordOutcomes(dir, g2, { id: "g2", status: "done" });
    const dedup = scoreboard(g2, weekOpts);
    assert.equal(dedup.totals.jobs, 3, "job 21 in both jobs.json and the log counts once");

    // Today (Sat Nov 28) holds none of these -> 0, while the week holds 3.
    const todayOut = scoreboard(g2, { range: "today", now: Date.UTC(2026, 10, 28, 12, 0), tz: "UTC" });
    assert.equal(todayOut.totals.jobs, 0);
    assert.equal(out.totals.jobs, 3);
  } finally {
    if (prevEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = prevEnv.HOME;
    if (prevEnv.XDG === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = prevEnv.XDG;
    if (prevEnv.INST === undefined) delete process.env.CONSTANCE_INSTANCE; else process.env.CONSTANCE_INSTANCE = prevEnv.INST;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// --- a Monday where Today equals This week ------------------------------------
{
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { recordOutcomes } = await import("./constance-outcomes.mjs");
  const { stateDir } = await import("./constance-jobs.mjs");

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sb-home-mon-"));
  const prevEnv = { HOME: process.env.HOME, XDG: process.env.XDG_STATE_HOME, INST: process.env.CONSTANCE_INSTANCE };
  process.env.HOME = home;
  delete process.env.XDG_STATE_HOME;
  delete process.env.CONSTANCE_INSTANCE;
  try {
    const dir = stateDir();
    // Monday 2026-11-30 15:00 UTC: today IS the week's first day.
    const now = Date.UTC(2026, 10, 30, 15, 0);
    const today = { range: "today", now, tz: "UTC" };
    const week = { range: "week", now, tz: "UTC" };

    // Every counted job finished today: one logged outcome (old goal), one live.
    recordOutcomes(dir, [
      job(31, "devin", { goal: "g0", status: "accepted",
        startedAt: Date.UTC(2026, 10, 30, 8), finishedAt: Date.UTC(2026, 10, 30, 9), tokens: { n: 100 } }),
    ], { id: "g0", status: "done" });
    const live = [
      job(32, "grok", { goal: "g1",
        startedAt: Date.UTC(2026, 10, 30, 10), finishedAt: Date.UTC(2026, 10, 30, 11), tokens: { n: 200 } }),
    ];
    const t = scoreboard(live, today);
    const w = scoreboard(live, week);
    assert.equal(t.totals.jobs, 2);
    assert.equal(w.totals.jobs, 2, "on Monday, Today and This week count the same jobs");
    assert.equal(t.totals.tokens, w.totals.tokens);

    // A job logged last week belongs to neither range on a Monday: the week
    // started today, so Today and This week still agree.
    recordOutcomes(dir, [
      job(33, "cursor", { goal: "g-1", status: "failed",
        startedAt: Date.UTC(2026, 10, 25, 8), finishedAt: Date.UTC(2026, 10, 25, 9) }),
    ], { id: "g-1", status: "done" });
    assert.equal(scoreboard(live, today).totals.jobs, 2);
    assert.equal(scoreboard(live, week).totals.jobs, 2, "last week's outcome is out of both ranges");
  } finally {
    if (prevEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = prevEnv.HOME;
    if (prevEnv.XDG === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = prevEnv.XDG;
    if (prevEnv.INST === undefined) delete process.env.CONSTANCE_INSTANCE; else process.env.CONSTANCE_INSTANCE = prevEnv.INST;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// --- pre-log jobs rebuilt from proving files; unproven fields say n/a ---------
{
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { stateDir } = await import("./constance-jobs.mjs");

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sb-home-rebuild-"));
  const prevEnv = { HOME: process.env.HOME, XDG: process.env.XDG_STATE_HOME, INST: process.env.CONSTANCE_INSTANCE };
  process.env.HOME = home;
  delete process.env.XDG_STATE_HOME;
  delete process.env.CONSTANCE_INSTANCE;
  try {
    const dir = stateDir();
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.UTC(2026, 10, 28, 12, 0);
    const weekOpts = { range: "week", now, tz: "UTC" };
    // job-log.jsonl proves job 40 fully except tokens; log.jsonl proves job 50
    // only as id+agent+verdict+time.
    fs.writeFileSync(path.join(dir, "job-log.jsonl"), [
      JSON.stringify({ id: 40, agent: "devin", model: "sonnet", startedAt: Date.UTC(2026, 10, 26, 9), status: "running", finishedAt: null }),
      JSON.stringify({ kind: "finish", jobId: 40, status: "accepted", finishedAt: Date.UTC(2026, 10, 26, 10), review: { verdict: "accept", note: "ok" } }),
    ].join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "log.jsonl"), [
      JSON.stringify({ at: Date.UTC(2026, 10, 26, 8), kind: "handoff", job: 50, agent: "kimi" }),
      JSON.stringify({ at: Date.UTC(2026, 10, 27, 9), kind: "review", job: 50, agent: "kimi", verdict: "send-back", text: "fix" }),
    ].join("\n") + "\n");

    const out = scoreboard([], weekOpts);
    assert.equal(out.totals.jobs, 2, "rebuilt jobs count in This week");
    assert.equal(out.totals.accepted, 1);
    assert.equal(out.totals.sentBack, 1);
    assert.equal(out.totals.tokens, null, "tokens were never recorded -> null, not 0");
    assert.ok(out.totals.notes.includes("tokens not available for 2 jobs"), `notes: ${out.totals.notes}`);
    const devin = out.rows.find((r) => r.agent === "devin" && r.model === "sonnet");
    assert.ok(devin, "job-log's proven model lands on its own row");
    assert.equal(devin.timeMs, 36e5, "real start/finish times give a real span");
    const kimi = out.rows.find((r) => r.agent === "kimi" && r.model === null);
    assert.equal(kimi.jobs, 1);
    const kimiUnknown = out.rows.find((r) => r.agent === "kimi" && r.model === "unknown");
    assert.ok(kimiUnknown.notes.includes("model not available for 1 job"), `notes: ${kimiUnknown.notes}`);
    assert.ok(kimiUnknown.notes.includes("timeMs not available for 1 job"), `notes: ${kimiUnknown.notes}`);

    // The goal range never sees rebuilt or logged jobs.
    assert.equal(scoreboard([], { range: "goal", goalId: "g9" }).totals.jobs, 0);
  } finally {
    if (prevEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = prevEnv.HOME;
    if (prevEnv.XDG === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = prevEnv.XDG;
    if (prevEnv.INST === undefined) delete process.env.CONSTANCE_INSTANCE; else process.env.CONSTANCE_INSTANCE = prevEnv.INST;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

console.log("constance-scoreboard.test.mjs: all assertions passed");
