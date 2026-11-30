// Constance PROVE-IT: three instances (A, B, C) each drain 20 fake jobs through
// the real copy slots (claimCopy/copySlotsEverywhere in constance-handouts),
// slot rules (constance-slots), the instance picker (constance-pool's
// nextInstance), sampler (constance-slotsampler) and Devin metric
// (constance-devinmetric). Job ids
// come from the real shared counter (constance-instances.nextJobId) and every
// job's branch/worktree from the real branchFor/worktreeFor, so uniqueness is
// proven on the real naming scheme. Asserts: the Devin slot metric is >= 80%,
// no sample ever shows more than CAP sessions (sim count AND the copy slots),
// no two running jobs ever share a file, a worktree path or a branch, and an
// old single-Constance state dir (jobs.json/goal-queue.json with no instance
// field, as written before 1.58) still loads and seeds the counter as A.
// All state is mktemp; nothing touches the real home or the project folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freeSlots, lockedFiles, runningSessions } from "./constance-slots.mjs";
import { nextInstance, POOL_FILE } from "./constance-pool.mjs";
import { copiesFor } from "./constance-ramp.mjs";
import { landDecision } from "./constance-autoland.mjs";
import { riskOf, reviewPrompt, parseVerdict, route } from "./constance-firstreview.mjs";
import { sample as slotSample, append as slotAppend, read as slotRead, intervals } from "./constance-slotsampler.mjs";
import { sample as metricSample, addSample, readSamples, summarize, TARGET } from "./constance-devinmetric.mjs";
import { INSTANCES, stateDir as instStateDir, sharedDir, nextJobId, branchFor, worktreeFor } from "./constance-instances.mjs";
import { openStore } from "./constance-jobs.mjs";
import { readGoalQueue } from "./constance-goalqueue.mjs";

const mkTmp = () => {
  for (const base of ["/var/tmp", os.tmpdir()]) {
    try { return fs.mkdtempSync(path.join(base, "constance-prove-")); } catch {}
  }
  throw new Error("no writable temp dir");
};
const tmp = mkTmp();
const realHome = process.env.HOME;
const realXdg = process.env.XDG_STATE_HOME;
process.env.HOME = path.join(tmp, "home");
process.env.XDG_STATE_HOME = path.join(tmp, "xdg");

const TICK_MS = 1000;
const REVIEW_TICKS = 2;
const MAX_TICKS = 400;
const START = 1_700_000_000_000;

const WT_ENV = { ...process.env, CONSTANCE_WORKTREES: path.join(tmp, "wts") };

// constance-handouts pulls in constance-ctx, which reads HOME/XDG_STATE_HOME
// and opens the store at import time — so it loads only after the fake env
// above is in place.
const { copySlotsEverywhere, claimCopy } = await import("./constance-handouts.mjs");

// Devin's published copy count is the live cap (constance-ramp's CAPS).
const CAP = copiesFor("devin");
// Two tasks per slot per instance keeps the pool saturated at the live cap
// (this was a flat 20 when Devin's cap was 10).
const TASKS_PER_INSTANCE = CAP * 2;
// Every fake job works in this one fake project dir so copySlots counts them.
const PROJECT_DIR = path.join(tmp, "project");

// ---- (4) first: the pre-1.58 single-Constance state dir. jobs.json and
// goal-queue.json carry no instance field; the dir itself IS instance A's
// state dir, so everything in it is A's history.
const base = path.join(tmp, "constance");
const stateDirs = INSTANCES.map((id) => instStateDir(id, base));
const shared = sharedDir(base);
fs.mkdirSync(base, { recursive: true });
fs.writeFileSync(path.join(base, "jobs.json"), JSON.stringify({
  goal: { text: "old goal", status: "done", dir: "/old/project", items: [] },
  jobs: [
    { id: 1, agent: "devin", status: "accepted", files: ["a.mjs"] },
    { id: 368, agent: "devin", status: "accepted", files: ["b.mjs"] },
  ],
  next: 369,
}));
fs.writeFileSync(path.join(base, "goal-queue.json"), JSON.stringify({
  goals: [{ id: "g1", text: "a queued goal", dir: "/old/project", addedAt: 1 }],
  paused: "", ownerPaused: false, ownerPausedAt: 0,
}));

const legacyStore = openStore(base).read();
assert.equal(legacyStore.next, 369, "legacy jobs.json loads with its next counter");
assert.equal(legacyStore.jobs.length, 2, "legacy jobs.json loads its jobs");
assert.equal(legacyStore.goal.text, "old goal", "legacy goal loads");
const legacyQueue = readGoalQueue(base);
assert.equal(legacyQueue.goals.length, 1, "legacy goal-queue.json loads its goals");
assert.equal(instStateDir("A", base), base, "the legacy dir is instance A's state dir");
assert.equal(nextJobId(shared, stateDirs), 369, "the shared counter seeds from the legacy dir (instance A's history)");
// 369 was consumed by the seed check; the pool's jobs start at 370.

const task = (instance, instIdx, j) => {
  const n = instIdx * TASKS_PER_INSTANCE + j;
  const jobId = nextJobId(shared, stateDirs);
  return {
    id: jobId,
    tag: `${instance}-${j + 1}`,
    instance,
    agent: "devin",
    task: `fake task ${instance}-${j + 1}`,
    report: `fake report ${instance}-${j + 1}`,
    files: [`src/${instance}/job-${jobId}.mjs`, `shared-${n % 32}.mjs`],
    worktree: worktreeFor(instance, jobId, WT_ENV),
    branch: branchFor(instance, jobId),
    ticks: 2 + ((n * 7 + instIdx) % 6),
    guardClean: n % 9 !== 4,
    diffInsideFiles: n % 9 !== 7,
    affected: n % 9 === 2
      ? { ran: 2, passed: 1, failed: [{ test: `fake-${instance}-${j + 1}.test.mjs`, tail: "not ok\nfake failure" }] }
      : { ran: 2, passed: 2, failed: [] },
    reviewReply: n % 8 === 3
      ? "VERDICT: FAIL\nfake reviewer found a problem"
      : n % 8 === 6
        ? "I cannot decide from this diff"
        : "VERDICT: PASS\nlooks fine",
    diff: n % 10 === 5
      ? "diff --git a/bin/constance-autoland.mjs b/bin/constance-autoland.mjs\n+merge"
      : `diff --git a/src/${instance}/job-${jobId}.mjs b/src/${instance}/job-${jobId}.mjs\n+fake`,
    agentClaimedPass: n % 12 !== 8,
  };
};

const instances = INSTANCES.map((name, instIdx) => ({
  name,
  queue: Array.from({ length: TASKS_PER_INSTANCE }, (_, j) => task(name, instIdx, j)),
  jobs: [],
}));

function runPool(onTick) {
  const allJobs = () => instances.flatMap((i) => i.jobs);
  const outcomes = new Map();
  const done = () => instances.every((i) => i.queue.length === 0 && i.jobs.every((j) => outcomes.has(j.id)));
  const decide = (job) => {
    const prompt = reviewPrompt(job, job.diff, job.report);
    assert.ok(prompt.includes("VERDICT:"), `job ${job.id} review prompt keeps the verdict contract`);
    const verdict = parseVerdict(job.reviewReply);
    const risky = riskOf(job, job.files, job.diff);
    const review = route({ risky: risky.risky, verdict: verdict.verdict, jobStatus: job.status, agentClaimedPass: job.agentClaimedPass });
    const landing = landDecision({ guardClean: job.guardClean, diffInsideFiles: job.diffInsideFiles, affected: job.affected, enabled: true });
    const locked = lockedFiles(allJobs(), now);
    for (const f of job.files) assert.ok(locked.has(f), `job ${job.id} finished files stay locked until decided`);
    if (review === "auto-accept" && landing.land) {
      job.status = "accepted";
      outcomes.set(job.id, "landed");
    } else {
      job.status = "sent back";
      job.why = review !== "auto-accept" ? `review ${review}` : landing.reason;
      outcomes.set(job.id, "lead");
    }
  };
  const eligible = (inst, locked) => inst.queue.filter((t) => t.files.every((f) => !locked.has(f)));

  let now = START;
  let ticks = 0;
  let maxRunning = 0;
  let stalled = 0;
  for (ticks = 1; ticks <= MAX_TICKS && !done(); ticks++) {
    now += TICK_MS;
    let activity = 0;
    for (const job of allJobs()) {
      if (job.status === "running" && job.finishAt <= now) {
        job.status = "finished";
        job.finishedAt = now;
        activity++;
      }
    }
    for (const job of allJobs()) {
      if (job.status === "finished" && !outcomes.has(job.id) && now - job.finishedAt >= REVIEW_TICKS * TICK_MS) {
        decide(job);
        activity++;
      }
    }
    while (freeSlots(allJobs(), CAP, "devin") > 0) {
      const locked = lockedFiles(allJobs(), now);
      const choices = instances.map((inst) => ({
        instance: inst.name,
        ready: eligible(inst, locked).length,
        running: runningSessions(inst.jobs, "devin"),
      }));
      const name = nextInstance(choices);
      if (!name) break;
      const inst = instances.find((i) => i.name === name);
      const idx = inst.queue.findIndex((t) => t.files.every((f) => !locked.has(f)));
      assert.ok(idx >= 0, `${name} was chosen with no eligible task`);
      const spec = inst.queue.splice(idx, 1)[0];
      const copy = claimCopy({ jobs: allJobs() }, "devin", PROJECT_DIR, CAP);
      assert.ok(copy > 0, `job ${spec.id} claims a copy slot`);
      inst.jobs.push({ ...spec, dir: PROJECT_DIR, copy, status: "running", startedAt: now, finishAt: now + spec.ticks * TICK_MS });
      activity++;
    }

    const running = allJobs().filter((j) => j.status === "running");
    const sessions = runningSessions(allJobs(), "devin");
    assert.ok(sessions <= CAP, `tick ${ticks}: ${sessions} sessions over the ${CAP}-copy cap`);
    assert.ok(running.length <= CAP, `tick ${ticks}: ${running.length} running over the ${CAP}-copy cap`);
    maxRunning = Math.max(maxRunning, running.length);
    // The live copy slots themselves never hold more than the cap.
    const copies = copySlotsEverywhere({ jobs: allJobs() }, "devin", PROJECT_DIR);
    assert.ok(copies.length <= CAP, `tick ${ticks}: copy slots hold ${copies.length} copies over the ${CAP}-copy cap`);
    // The retired pool file is never written by the live slot code.
    assert.ok(!fs.existsSync(path.join(shared, POOL_FILE)), `tick ${ticks}: retired pool file ${POOL_FILE} exists`);
    for (let a = 0; a < running.length; a++) {
      for (let b = a + 1; b < running.length; b++) {
        const x = running[a], y = running[b];
        const sharedFile = x.files.find((f) => y.files.includes(f));
        assert.equal(sharedFile, undefined, `tick ${ticks}: jobs ${x.id} and ${y.id} share file ${sharedFile}`);
        assert.notEqual(x.worktree, y.worktree, `tick ${ticks}: jobs ${x.id} and ${y.id} share worktree ${x.worktree}`);
        assert.notEqual(x.branch, y.branch, `tick ${ticks}: jobs ${x.id} and ${y.id} share branch ${x.branch}`);
      }
    }
    if (onTick) {
      const locked = lockedFiles(allJobs(), now);
      onTick({
        now,
        running: running.length,
        readyQueued: instances.reduce((n, inst) => n + eligible(inst, locked).length, 0),
        inReview: allJobs().filter((j) => j.status === "finished").length,
        constanceRunning: !done(),
        idleCauses: { review: allJobs().filter((j) => j.status === "finished").length },
      });
    }
    if (activity === 0) {
      stalled++;
      assert.ok(stalled <= REVIEW_TICKS + 5, `simulation stalled at tick ${ticks} with work left`);
    } else {
      stalled = 0;
    }
  }
  assert.ok(done(), `simulation ended with ${ticks} ticks before every job landed or went to the lead`);
  return { ticks, maxRunning, outcomes };
}

try {
  fs.mkdirSync(process.env.HOME, { recursive: true });
  fs.mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
  const t0 = Date.now();

  // Every tick's slot state goes through the real sampler, then intervals feed
  // the real Devin metric — the same path constance-fakepool-metric proves.
  const slotDir = path.join(tmp, "slots");
  const metricDir = path.join(tmp, "metric");
  const run = runPool((snap) => {
    slotAppend(slotDir, slotSample({
      now: snap.now,
      running: snap.running,
      readyQueued: snap.readyQueued,
      inReview: snap.inReview,
      poolMax: CAP,
      constanceRunning: snap.constanceRunning,
      idleCauses: snap.idleCauses,
    }));
  });

  const allJobs = instances.flatMap((i) => i.jobs);
  assert.equal(run.outcomes.size, INSTANCES.length * TASKS_PER_INSTANCE, "every fake job reached an outcome");
  assert.equal(run.maxRunning, CAP, "the shared pool actually filled to its cap");
  const wts = allJobs.map((j) => j.worktree);
  const branches = allJobs.map((j) => j.branch);
  assert.equal(new Set(wts).size, wts.length, "two jobs share a worktree path");
  assert.equal(new Set(branches).size, branches.length, "two jobs share a branch");
  // Spot-check the real naming scheme: A stays flat, B/C get their own folder.
  const jobA = allJobs.find((j) => j.instance === "A");
  assert.ok(jobA.worktree.endsWith(path.join("job-" + jobA.id)), "A keeps the flat worktree path");
  assert.equal(jobA.branch, `constance/job-${jobA.id}`);
  const jobB = allJobs.find((j) => j.instance === "B");
  assert.ok(jobB.worktree.endsWith(path.join("b", "job-" + jobB.id)), "B's worktree sits under b/");
  assert.equal(jobB.branch, `constance-b/job-${jobB.id}`);

  // (2) At no recorded sample did sessions exceed the cap.
  const records = slotRead(slotDir);
  assert.ok(records.length > 10, `expected many slot samples, got ${records.length}`);
  for (const r of records) {
    assert.ok(r.running <= CAP, `slot sample at ${r.t} shows ${r.running} running over ${CAP}`);
  }

  const spans = intervals(records);
  assert.ok(spans.length > 10, `expected many slot intervals, got ${spans.length}`);
  for (const sp of spans) {
    if (!sp.record) continue; // gap spans carry no state; none expected at 1 s ticks
    const r = sp.record;
    const rec = metricSample({
      t: sp.from,
      active: r.constance === true,
      running: r.running,
      ready: r.ready,
      inReview: r.review,
      max: r.max,
    });
    addSample(metricDir, rec);
  }
  const summary = summarize(readSamples(metricDir));
  assert.ok(summary.filledPct !== null, "the metric produced no active time");
  assert.ok(summary.filledPct >= TARGET, `Devin metric filledPct ${summary.filledPct}% below ${TARGET}%`);

  const elapsed = Date.now() - t0;
  console.log(
    `constance-prove: ok (filledPct ${summary.filledPct}%, avgRunning ${summary.avgRunning}, ` +
    `active ${summary.activeMinutes} min, max running ${run.maxRunning}, ${run.ticks} ticks, ${elapsed} ms)`,
  );
} finally {
  process.env.HOME = realHome;
  process.env.XDG_STATE_HOME = realXdg;
  fs.rmSync(tmp, { recursive: true, force: true });
}
