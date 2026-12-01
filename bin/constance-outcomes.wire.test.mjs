// Wiring: beginGoal records the finished goal's jobs in the outcomes log before
// it clears the job list, so a new goal doesn't erase the old one's scores.
// Driven through the real `start` command in a fake state dir: two finished
// goals in one week both end up in the scoreboard's "This week" range.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";
import { openStore } from "./constance-jobs.mjs";
import { readOutcomes } from "./constance-outcomes.mjs";
import { scoreboard, rangeLabel } from "./constance-scoreboard.mjs";

const { root, state, bin, repo, run } = makeWorld("constance-outcomes-wire-");
const storeDir = path.join(state, "omarchy/agent-usage-tabs/constance");
const store = openStore(storeDir);

// A brain that does nothing: the driver may launch it, but it never delegates,
// so the seeded goals are the only jobs in play and the test stays deterministic.
fs.writeFileSync(path.join(bin, "claude"), "#!/bin/bash\nsleep 300\n", { mode: 0o755 });

const now = Date.now();
const job = (id, goal) => ({
  id, goal, agent: "grok", model: "opus", status: "accepted",
  createdAt: now - 120000, startedAt: now - 60000, finishedAt: now,
  tokens: { n: 100 }, summary: `job ${id}`,
});
const seedGoal = (goal, jobs) => store.update((s) => {
  s.goal = { id: goal, text: `goal ${goal}`, dir: repo, items: [], status: "done", startedAt: now - 120000, finishedAt: now };
  s.jobs = jobs;
  return s;
});

// Goal 1 finished with two accepted jobs; starting goal 2 records them.
seedGoal("g1", [job(1, "g1"), job(2, "g1")]);
assert.equal(run("start", "--dir", repo, "--goal", "second goal").status, 0);
run("stop");

// Goal 2 finished with one accepted job; starting goal 3 records it.
seedGoal("g2", [job(3, "g2")]);
assert.equal(run("start", "--dir", repo, "--goal", "third goal").status, 0);
run("stop");

// Both finished goals are on record, each with its accepted jobs.
const outcomes = readOutcomes(storeDir);
const goals = [...new Set(outcomes.map((o) => o.goal))].sort();
assert.deepEqual(goals, ["g1", "g2"], "two distinct goals recorded: " + JSON.stringify(goals));
assert.equal(outcomes.length, 3, "both goals' jobs recorded: " + JSON.stringify(outcomes.map((o) => [o.id, o.goal, o.result])));
assert.ok(outcomes.every((o) => o.result === "accepted"), "every recorded job was accepted");

// This week counts both goals: the scoreboard reads the outcomes log for the
// clock range, so the goals jobs.json no longer holds still tally.
const week = scoreboard([], { range: "week", stateDir: storeDir });
assert.equal(week.range, "week");
assert.equal(rangeLabel("week"), "This week");
assert.equal(week.totals.jobs, 3, "This week counts all three jobs across both goals: " + JSON.stringify(week.totals));
assert.equal(week.totals.accepted, 3, "This week counts both goals' accepted jobs: " + JSON.stringify(week.totals));

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-outcomes.wire.test.mjs: all assertions passed");