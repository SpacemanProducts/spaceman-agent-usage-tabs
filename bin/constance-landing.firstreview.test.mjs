// Tests for the first-review wiring in batchReviewCmd (bin/constance-landing.mjs):
// a routine self-merged job is handed to a free copy agent as a read-only
// review job (the merged job gets firstReviewJob, the review job
// firstReviewOf); a finished review with a clean PASS verdict auto-accepts
// through the same ok path --apply uses; FAIL or an unclear verdict sends the
// job back to the lead's batch; a risky job (riskOf hit) and a job with no
// free agent skip the handout and stay with the lead. Practice mode is on in
// a fake settings.json, so handOut only logs the prompt and the review job is
// born finished — the test then writes the verdict into its summary, the way
// a real finished review would carry it. Scratch git repos and state live
// under mktemp dirs and are removed at the end; no agent is ever launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Scratch root: /var/tmp first, /tmp as fallback; everything is removed at the end.
let root = "";
for (const base of ["/var/tmp", "/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-firstreview-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const fakeHome = path.join(root, "home");
const state = path.join(root, "state");
const config = path.join(root, "config");
const cache = path.join(root, "cache");
for (const d of [fakeHome, state, config, cache]) fs.mkdirSync(d, { recursive: true });
process.env.HOME = fakeHome;
process.env.XDG_STATE_HOME = state;
process.env.XDG_CONFIG_HOME = config;
process.env.XDG_CACHE_HOME = cache;
process.env.GIT_AUTHOR_NAME = "constance-test";
process.env.GIT_AUTHOR_EMAIL = "constance-test@example.invalid";
process.env.GIT_COMMITTER_NAME = "constance-test";
process.env.GIT_COMMITTER_EMAIL = "constance-test@example.invalid";
process.env.CONSTANCE_RAMP_GAP_MS = "0";

// A fake /proc so readMachine() never depends on the real one.
const proc = path.join(root, "proc");
fs.mkdirSync(proc, { recursive: true });
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.20 0.30 1/100 1\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       16384000 kB\nMemAvailable:    8192000 kB\n");
process.env.CONSTANCE_PROC = proc;

const cdir = path.join(state, "omarchy/agent-usage-tabs/constance");
const dataDir = path.dirname(cdir);
fs.mkdirSync(cdir, { recursive: true });
const jobsFile = path.join(cdir, "jobs.json");
const reviewsFile = path.join(cdir, "reviews.json");
const settingsFile = path.join(dataDir, "settings.json");
const dataFile = path.join(dataDir, "data.json");

// Practice mode on: handOut logs the prompt and the job is born finished.
fs.writeFileSync(settingsFile, JSON.stringify({
  constancePractice: true, constanceDevinPlanQuota: true,
}));

// A scratch repo standing in for the project: a base commit, a routine change
// (widget.js — touches nothing riskOf flags) and a risky one (a guard file).
const repo = path.join(root, "repo");
fs.mkdirSync(repo, { recursive: true });
const git = (...a) => {
  const r = spawnSync("git", a, { cwd: repo, encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
git("init", "-q");
git("config", "user.name", "constance-test");
git("config", "user.email", "constance-test@example.invalid");
fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
git("add", "-A"); git("commit", "-qm", "base");
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const widget = 1;\n");
git("add", "-A"); git("commit", "-qm", "routine work");
const shaRoutine = git("rev-parse", "HEAD");
fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
fs.writeFileSync(path.join(repo, "bin", "constance-guard.mjs"), "// fake guard\n");
git("add", "-A"); git("commit", "-qm", "guard tweak");
const shaRisky = git("rev-parse", "HEAD");

// jobs.json with a running goal on the scratch repo; next far ahead so the
// review jobs handOut creates get their own ids.
fs.writeFileSync(jobsFile, JSON.stringify({
  goal: { id: 7, status: "running", dir: repo, startedAt: Date.now() },
  jobs: [], next: 1000, guards: {},
}));

// data.json: one available copy agent (devin, limit 10). percent is a fraction.
const devin = (percent) => ({ id: "devin", name: "Devin", limits: [{ title: "Session", percent, resetsAt: null }] });
const writeData = (agents) => fs.writeFileSync(dataFile, JSON.stringify({ generatedAt: Date.now(), agents }));
writeData([devin(0.1)]);
fs.writeFileSync(path.join(dataDir, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

const readJobs = () => JSON.parse(fs.readFileSync(jobsFile, "utf8"));
const writeJobs = (d) => fs.writeFileSync(jobsFile, JSON.stringify(d, null, 2) + "\n");
const findJob = (id) => readJobs().jobs.find((j) => j.id === id);
const setJob = (id, patch) => {
  const d = readJobs();
  const j = d.jobs.find((x) => x.id === id);
  assert.ok(j, `job ${id} exists`);
  Object.assign(j, patch);
  writeJobs(d);
};
// A merged job waiting on the batch review, plus its reviews.json pending entry.
const addMerged = (id, extra = {}) => {
  const j = {
    id, goal: 7, agent: "grok", worker: "grok", status: "merged",
    dir: repo, repo, task: `task ${id}`, files: ["src/widget.js"],
    branch: `constance/job-${id}`, mergeCommit: shaRoutine,
    mergedAt: 1000 + id, startedAt: Date.now() - 1000, finishedAt: Date.now() - 500,
    summary: `did task ${id}`, ...extra,
  };
  const d = readJobs();
  d.jobs.push(j);
  writeJobs(d);
  let r = { pending: [], reviewed: [] };
  try { r = JSON.parse(fs.readFileSync(reviewsFile, "utf8")); } catch {}
  r.pending.push({ job: j.id, commit: j.mergeCommit, branch: j.branch, at: Date.now() });
  fs.writeFileSync(reviewsFile, JSON.stringify(r, null, 2) + "\n");
  return j;
};

const landing = await import("./constance-landing.mjs");
landing.bindLandingDeps({ sweep() {}, autoNext() { return ""; } });
const { batchReviewCmd } = landing;

// Run batchreview bare and capture everything it prints.
const runBatch = () => {
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => { writes.push(String(s)); return true; };
  try { batchReviewCmd(); } finally { process.stdout.write = orig; }
  return writes.join("");
};

try {
  // ---- path 1: a routine merged job goes to a free agent for first review ----
  addMerged(501);
  const out1 = runBatch();
  assert.match(out1, /first review/, "the handout is announced");
  const m501 = findJob(501);
  assert.equal(m501.status, "merged", "the merged job itself is untouched");
  assert.ok(Number.isFinite(m501.firstReviewJob), "merged job links its review job");
  const r1 = findJob(m501.firstReviewJob);
  assert.equal(r1.firstReviewOf, 501, "review job links back to the merged job");
  assert.equal(r1.agent, "devin", "the free copy agent took it");
  assert.deepEqual(r1.files, [], "the review is read-only: no files");
  assert.equal(r1.status, "finished", "practice mode: born finished, nothing launched");
  assert.match(r1.summary, /^\(practice run/, "practice summary, not a real verdict yet");
  assert.ok(!r1.worktree && !r1.branch, "no worktree or branch for a read-only review");
  assert.match(r1.prompt, /VERDICT: PASS/, "the prompt carries the verdict contract");
  assert.match(out1, /No merged jobs need the lead right now/, "nothing is left for the lead");

  // ---- path 2: a finished PASS verdict auto-accepts through the ok path ----
  setJob(r1.id, { summary: "VERDICT: PASS\nmatches the task, diff is clean" });
  const out2 = runBatch();
  const afterPass = findJob(501);
  assert.equal(afterPass.status, "accepted", "clean pass auto-accepts the merge");
  assert.equal(findJob(r1.id).status, "accepted", "the review job leaves the finished queue");
  assert.match(findJob(r1.id).reviewNote, /first review of job 501: pass/);
  assert.match(out2, /auto-accepted/, "the auto-accept is announced");
  const reviews = JSON.parse(fs.readFileSync(reviewsFile, "utf8"));
  assert.ok(reviews.reviewed.some((e) => e.job === 501 && e.verdict === "ok"), "reviews.json records the ok");

  // ---- path 3a: a finished FAIL verdict goes back to the lead's batch ----
  addMerged(502);
  runBatch(); // hands out the first review
  const r2id = findJob(502).firstReviewJob;
  assert.ok(r2id, "job 502 got a first review");
  setJob(r2id, { summary: "VERDICT: FAIL\nit broke the build" });
  const out4 = runBatch();
  assert.equal(findJob(502).status, "merged", "a fail never auto-accepts");
  assert.equal(findJob(r2id).status, "accepted", "the review job still leaves the queue");
  assert.match(findJob(r2id).reviewNote, /first review of job 502: fail/);
  assert.match(out4, /Batch review: 1 merged job[\s\S]*502/, "the lead's batch names job 502");

  // ---- path 3b: an unclear verdict goes back to the lead's batch too ----
  addMerged(503);
  const out5 = runBatch(); // 502's dead review -> batch; 503 -> first review
  const r3id = findJob(503).firstReviewJob;
  assert.ok(r3id, "job 503 got a first review");
  assert.match(out5, /Batch review: 1 merged job/, "only the dead-reviewed 502 is lead-bound");
  setJob(r3id, { summary: "the diff looks fine to me" }); // no VERDICT line -> unclear
  const out6 = runBatch();
  assert.equal(findJob(503).status, "merged", "unclear never auto-accepts");
  assert.equal(findJob(r3id).status, "accepted");
  assert.match(findJob(r3id).reviewNote, /first review of job 503: unclear/);
  assert.match(out6, /Batch review: 2 merged jobs[\s\S]*503/, "502 and 503 are both lead-bound now");

  // ---- path 4: a risky job skips the first review and stays with the lead ----
  addMerged(504, { mergeCommit: shaRisky, files: ["bin/constance-guard.mjs"] });
  const countBefore = readJobs().jobs.length;
  const out7 = runBatch();
  assert.equal(findJob(504).status, "merged");
  assert.equal(findJob(504).firstReviewJob, undefined, "no first review is handed out");
  assert.ok(!readJobs().jobs.some((j) => j.firstReviewOf === 504), "no review job was created");
  assert.equal(readJobs().jobs.length, countBefore, "job count unchanged");
  assert.match(out7, /Batch review: 3 merged jobs[\s\S]*504/, "the risky job is in the lead's batch");

  // ---- path 5: no free agent -> the job stays with the lead ----
  writeData([devin(0.95)]); // devin at the wall: judged unavailable
  addMerged(505);
  const countBeforeE = readJobs().jobs.length;
  const out8 = runBatch();
  assert.equal(findJob(505).status, "merged");
  assert.equal(findJob(505).firstReviewJob, undefined, "no first review is handed out");
  assert.ok(!readJobs().jobs.some((j) => j.firstReviewOf === 505), "no review job was created");
  assert.equal(readJobs().jobs.length, countBeforeE, "job count unchanged");
  assert.match(out8, /Batch review: 4 merged jobs[\s\S]*505/, "the job is in the lead's batch");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.firstreview.test.mjs: ok");
