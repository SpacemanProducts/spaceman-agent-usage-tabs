// constance-outcomes.mjs: the append-only outcomes log. recordOutcomes writes
// one JSON line per finished job (id, agent, model, result, finishedAt,
// seconds, tokens, goal), is idempotent by job id, appends a newer line when a
// job's outcome changes, skips practice/running jobs and a live goal, and
// readOutcomes keeps the latest line per id. mktemp dirs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { outcomesFile, readOutcomes, recordOutcomes, outcomeToJob, recoveredJobs, defaultStateDir } from "./constance-outcomes.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-outcomes-"));
const dirs = [];
const stateDir = () => { const d = tmp(); dirs.push(d); return d; };

const job = (id, extra = {}) => ({
  id, goal: "g1", agent: "devin", model: "opus",
  createdAt: 1000, startedAt: 2000, finishedAt: 62000,
  tokens: { n: 500 }, status: "accepted", summary: "did the thing", ...extra,
});

// --- recordOutcomes: one line per finished job, all fields -----------------
{
  const dir = stateDir();
  const goal = { id: "g1", status: "done" };
  const res = recordOutcomes(dir, [
    job(1),
    job(2, { agent: "grok", model: null, status: "sent back", tokens: undefined, startedAt: undefined, finishedAt: undefined, createdAt: 5000 }),
    job(3, { agent: "cursor", status: "failed", model: undefined }),
    job(4, { status: "running", finishedAt: undefined }),          // not ended -> skipped
    job(5, { status: "waiting", finishedAt: undefined }),          // never ran -> skipped
    job(6, { summary: "(practice run g1)", status: "finished" }),  // practice -> skipped
  ], goal);
  assert.equal(res.added, 3, "only the three ended non-practice jobs");

  const lines = fs.readFileSync(outcomesFile(dir), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(lines.length, 3);
  const one = lines.find((l) => l.id === 1);
  assert.equal(one.agent, "devin");
  assert.equal(one.model, "opus");
  assert.equal(one.result, "accepted");
  assert.equal(one.finishedAt, 62000);
  assert.equal(one.seconds, 60, "seconds = (finishedAt - startedAt) / 1000");
  assert.equal(one.tokens, 500);
  assert.equal(one.goal, "g1");
  assert.ok(Number.isFinite(one.at), "line carries a write timestamp");

  const two = lines.find((l) => l.id === 2);
  assert.equal(two.result, "sent-back");
  assert.equal(two.model, null);
  assert.equal(two.tokens, null, "unrecorded tokens stay null, never guessed");
  assert.equal(two.seconds, null);
  assert.equal(two.finishedAt, null);

  const three = lines.find((l) => l.id === 3);
  assert.equal(three.result, "failed", "failed/refused/stopped/finished all map to failed");
  assert.equal(three.model, null);
}

// --- result mapping ----------------------------------------------------------
{
  const dir = stateDir();
  recordOutcomes(dir, [
    job(10, { status: "merged" }),
    job(11, { status: "refused", finishedAt: 70000 }),
    job(12, { status: "stopped", finishedAt: 71000 }),
    job(13, { status: "finished", finishedAt: 72000 }),   // awaiting review at goal end
    job(14, { status: "conflict", finishedAt: 73000 }),
  ], { id: "g1", status: "done" });
  const byId = Object.fromEntries(readOutcomes(dir).map((o) => [o.id, o.result]));
  assert.deepEqual(byId, { 10: "accepted", 11: "failed", 12: "failed", 13: "failed", 14: "failed" });
}

// --- idempotent by job id -----------------------------------------------------
{
  const dir = stateDir();
  const goal = { id: "g1", status: "done" };
  const jobs = [job(20), job(21, { agent: "grok", status: "sent back" })];
  assert.equal(recordOutcomes(dir, jobs, goal).added, 2);
  assert.equal(recordOutcomes(dir, jobs, goal).added, 0, "same jobs again -> nothing appended");
  assert.equal(fs.readFileSync(outcomesFile(dir), "utf8").trim().split("\n").length, 2);

  // A job whose outcome changed gets a newer line; readOutcomes keeps the last.
  const changed = [job(20, { status: "sent back" }), job(21, { agent: "grok", status: "sent back" })];
  assert.equal(recordOutcomes(dir, changed, goal).added, 1, "only the changed job is re-logged");
  const out = readOutcomes(dir);
  assert.equal(out.length, 2, "still one entry per job id");
  assert.equal(out.find((o) => o.id === 20).result, "sent-back", "latest line wins");
  assert.equal(out.find((o) => o.id === 21).result, "sent-back");
}

// --- goal still live -> nothing recorded --------------------------------------
{
  const dir = stateDir();
  for (const status of ["running", "paused"]) {
    assert.equal(recordOutcomes(dir, [job(30, { status: "accepted" })], { id: "g1", status }).added, 0);
  }
  assert.equal(readOutcomes(dir).length, 0);
  // No goal at all still records jobs (goal id falls back to the job's own).
  assert.equal(recordOutcomes(dir, [job(31, { goal: undefined })], null).added, 1);
  assert.equal(readOutcomes(dir)[0].goal, null);
}

// --- missing dir / bad lines ---------------------------------------------------
{
  const dir = stateDir();
  assert.deepEqual(readOutcomes(dir), [], "no file -> empty, not an error");
  fs.writeFileSync(outcomesFile(dir), "not json\n{\"id\":1,\"result\":\"accepted\"}\n{\"id\":1,\"result\":\"failed\"}\n");
  const out = readOutcomes(dir);
  assert.equal(out.length, 1);
  assert.equal(out[0].result, "failed", "latest line per id wins even mid-file");
}

// --- outcomeToJob: the scoreboard shape ----------------------------------------
{
  const j = outcomeToJob({ id: 5, agent: "devin", model: "opus", result: "accepted", finishedAt: 62000, seconds: 60, tokens: 500, goal: "g1" });
  assert.equal(j.status, "accepted");
  assert.equal(j.finishedAt, 62000);
  assert.equal(j.startedAt, 62000 - 60000, "seconds -> startedAt so timeMs is the recorded span");
  assert.deepEqual(j.tokens, { n: 500 });
  const bare = outcomeToJob({ id: 6, agent: "grok", model: null, result: "failed", finishedAt: 1000, seconds: null, tokens: null });
  assert.equal(bare.status, "failed");
  assert.equal(bare.model, undefined, "unrecorded model stays absent -> unknown row + note");
  assert.equal(bare.startedAt, undefined);
  assert.equal(bare.tokens, undefined);
}

// --- recoveredJobs: rebuild only from proving data ------------------------------
{
  const dir = stateDir();
  const from = 100000;
  // job-log.jsonl: a launch + finish pair proves id/agent/model/times/status.
  fs.writeFileSync(path.join(dir, "job-log.jsonl"), [
    JSON.stringify({ id: 40, agent: "devin", model: "sonnet", startedAt: 150000, status: "running", finishedAt: null }),
    JSON.stringify({ kind: "finish", jobId: 40, status: "accepted", finishedAt: 200000, review: { verdict: "accept", note: "ok" } }),
    // A launch with no finish proves a start, not an end -> not counted.
    JSON.stringify({ id: 41, agent: "grok", model: "unknown", startedAt: 160000, status: "running", finishedAt: null }),
    // Finished before `from` -> out of range.
    JSON.stringify({ id: 42, agent: "cursor", model: "auto", startedAt: 50000, status: "running", finishedAt: null }),
    JSON.stringify({ kind: "finish", jobId: 42, status: "accepted", finishedAt: 90000, review: null }),
  ].join("\n") + "\n");
  // log.jsonl: review entries prove id/agent/verdict/time for jobs job-log missed.
  fs.writeFileSync(path.join(dir, "log.jsonl"), [
    JSON.stringify({ at: 140000, kind: "handoff", job: 50, agent: "kimi" }),
    JSON.stringify({ at: 210000, kind: "review", job: 50, agent: "kimi", verdict: "send-back", text: "fix it" }),
    JSON.stringify({ at: 220000, kind: "review", job: 51, agent: "amp", verdict: "accept" }),
    JSON.stringify({ at: 230000, kind: "practice", job: 52, agent: "devin" }),
    JSON.stringify({ at: 240000, kind: "review", job: 52, agent: "devin", verdict: "accept" }), // practice job: never counted
    JSON.stringify({ at: 250000, kind: "review", job: 50, agent: "kimi", verdict: "accept" }), // re-review: latest wins
  ].join("\n") + "\n");

  const got = recoveredJobs(dir, from);
  const byId = Object.fromEntries(got.map((j) => [j.id, j]));
  assert.deepEqual(Object.keys(byId).sort(), ["40", "50", "51"], "only provably-finished in-range jobs");
  assert.equal(byId[40].agent, "devin");
  assert.equal(byId[40].model, "sonnet");
  assert.equal(byId[40].status, "accepted");
  assert.equal(byId[40].startedAt, 150000);
  assert.equal(byId[40].finishedAt, 200000, "real finish time, not the review time");
  assert.equal(byId[40].tokens, undefined, "tokens are never guessed");
  assert.equal(byId[41], undefined, "launch without finish is not an outcome");
  assert.equal(byId[42], undefined, "finished before the range start");
  assert.equal(byId[50].status, "accepted", "latest review verdict wins");
  assert.equal(byId[50].finishedAt, 250000);
  assert.equal(byId[50].agent, "kimi");
  assert.equal(byId[50].model, undefined, "log.jsonl proves no model -> absent, not guessed");
  assert.equal(byId[50].startedAt, undefined, "no proven start -> timeMs stays not available");
  assert.equal(byId[51].status, "accepted");
  assert.equal(byId[52], undefined, "practice jobs never count");

  // exclude skips ids already known (current jobs / outcomes).
  const excl = recoveredJobs(dir, from, new Set(["40", "50", "51"]));
  assert.deepEqual(excl, []);
}

// --- defaultStateDir follows the instance --------------------------------------
{
  const env = { HOME: "/home/x", CONSTANCE_INSTANCE: "B" };
  assert.ok(defaultStateDir(env).endsWith("constance-b"), defaultStateDir(env));
  assert.ok(!defaultStateDir({ HOME: "/home/x" }).endsWith("-b"));
  assert.ok(defaultStateDir({ HOME: "/home/x", CONSTANCE_INSTANCE: "C" }).endsWith("constance-c"));
  assert.ok(!defaultStateDir({ HOME: "/home/x", CONSTANCE_INSTANCE: "Z" }).endsWith("-z"), "unknown instance = A");
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
console.log("constance-outcomes.test.mjs: all assertions passed");
