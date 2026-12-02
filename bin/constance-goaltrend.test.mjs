// constance-goaltrend (job 1563): a finished goal leaves one kind:"goal" record
// in outcomes.jsonl — the free agents' tokens per 1% of the Lead Chef's session
// — and status exposes the last ~10 goals' perPct as goalTrend for the panel's
// calm trend line. Job readers (readOutcomes, outcomeToJob, scoreboard) never
// see goal records. Driven through the real code path: recordOutcomes() with
// finished goals plus statusPayload() on a fake-HOME scratch state dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeScratchDir } from "./scratch-root.mjs";

const root = makeScratchDir("constance-goaltrend-");
assert.ok(root, "scratch dir");
const home = path.join(root, "home");
const xdg = path.join(root, "state");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = xdg;
delete process.env.CONSTANCE_INSTANCE;
const TABS = path.join(xdg, "omarchy/agent-usage-tabs");
const DIR = path.join(TABS, "constance");
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const { recordOutcomes, readOutcomes, readGoalOutcomes, outcomeToJob, outcomesFile } = await import("./constance-outcomes.mjs");
const { scoreboard } = await import("./constance-scoreboard.mjs");
const { addSample, TARGET_PER_PCT } = await import("./constance-leverage.mjs");
const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
assert.equal(store.dir, DIR, "the fake env drives the store dir");

const levFile = path.join(DIR, "leverage.jsonl");
const t0 = Date.now() - 3600e3;
const goal = (id, startedAt, finishedAt) => ({ id, text: `goal ${id}`, dir: "/p", status: "done", startedAt, finishedAt });
const job = (id, g, tokens, extra = {}) => ({
  id, goal: g, agent: "devin", status: "accepted", createdAt: started0(g) - 1,
  startedAt: started0(g), finishedAt: started0(g) + 1000, tokens: { n: tokens }, summary: `job ${id}`, ...extra,
});
const started0 = (g) => (g === "g1" ? t0 + 10e3 : t0 + 2010e3);

// Goal g1 ran t0..t0+1800s: the Lead Chef's Session window rose 0.10 -> 0.30
// inside it (20 points spent); its two jobs burned 100M worker tokens, so
// perPct = 100M / 20 = 5M. The 0.9 sample lands after g1 finished but before
// g2 started, so it must not count for either goal.
addSample(levFile, { at: t0 + 20e3, used: 0.1 });
addSample(levFile, { at: t0 + 30e3, used: 0.3 });
addSample(levFile, { at: t0 + 1850e3, used: 0.9 });
const g1 = goal("g1", t0, t0 + 1800e3);
const j1 = [job(1, "g1", 60e6), job(2, "g1", 40e6, { agent: "grok" })];
assert.equal(recordOutcomes(DIR, j1, g1).added, 3, "two job lines + the goal record");

// Goal g2 ran t0+2000s..t0+2100s: window rose 0.50 -> 0.70 (20 points); one job,
// 200M tokens -> perPct = 10M, exactly the target.
addSample(levFile, { at: t0 + 2015e3, used: 0.5 });
addSample(levFile, { at: t0 + 2025e3, used: 0.7 });
const g2 = goal("g2", t0 + 2000e3, t0 + 2100e3);
const j2 = [job(3, "g2", 200e6)];
assert.equal(recordOutcomes(DIR, j2, g2).added, 2, "one job line + the goal record");

// --- the goal record: written once, with the leverage math -------------------
{
  const goals = readGoalOutcomes(DIR);
  assert.equal(goals.length, 2, "one record per finished goal");
  const [r1, r2] = goals;
  assert.equal(r1.kind, "goal");
  assert.equal(r1.goalId, "g1");
  assert.equal(r1.finishedAt, g1.finishedAt);
  assert.equal(r1.tokens, 100e6, "free-agent token total for the goal");
  assert.equal(r1.sessionPct, 20, "session points spent inside the goal window only");
  assert.equal(r1.perPct, 5e6, "tokens per 1% — the post-finish 0.9 sample is excluded");
  assert.equal(r2.goalId, "g2");
  assert.equal(r2.perPct, 10e6);
  assert.equal(r2.tokens, 200e6);

  // Once per goal: recording the same finished goal again appends nothing.
  assert.equal(recordOutcomes(DIR, j1, g1).added, 0, "same goal again -> nothing appended");
  assert.equal(readGoalOutcomes(DIR).length, 2);
  const goalLines = fs.readFileSync(outcomesFile(DIR), "utf8").trim().split("\n").map(JSON.parse).filter((l) => l.kind === "goal");
  assert.equal(goalLines.length, 2, "still exactly one kind:goal line per goal");
}

// --- job readers never see goal records ---------------------------------------
{
  const jobs = readOutcomes(DIR);
  assert.equal(jobs.length, 3, "readOutcomes keeps only job lines");
  assert.ok(jobs.every((o) => o.id != null && o.kind !== "goal"));
  for (const g of readGoalOutcomes(DIR)) assert.equal(outcomeToJob(g), null, "a goal record is never a job");
  const week = scoreboard([], { range: "week", stateDir: DIR, now: Date.now(), tz: "UTC" });
  assert.equal(week.totals.jobs, 3, "This week counts the three jobs, not the two goal records");
}

// --- status exposes the trend --------------------------------------------------
{
  V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });
  const p = V.statusPayload();
  assert.ok(p.goalTrend, "statusPayload carries goalTrend");
  assert.equal(p.goalTrend.target, TARGET_PER_PCT);
  assert.deepEqual(p.goalTrend.perPct, [5e6, 10e6], "last goals' perPct, oldest first");
  const week = p.board.scoreboard.ranges.find((r) => r.range === "week");
  assert.equal(week.totals.jobs, 3, "the scoreboard in status is unaffected by goal records");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-goaltrend.test.mjs: all assertions passed");
