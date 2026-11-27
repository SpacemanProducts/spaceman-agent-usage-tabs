// Fake-pool metric: the constance-fakepool scenario (3 instances x 20 jobs)
// run again, but every tick's slot state is recorded through the real
// constance-slotsampler (sample/append/read/intervals) and then scored by
// constance-devinmetric. Asserts the Devin metric — share of active time all
// 10 copy slots were filled — is >= 80%, that running never exceeds 10, that
// no two running jobs share a file or a branch, that each of A, B and C ran
// jobs, that a legacy single-Constance state dir still loads, and that a
// single-instance run still finishes every job. All state is mktemp.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freeSlots, lockedFiles, runningSessions } from "./constance-slots.mjs";
import { acquire, release, nextInstance, MAX_COPIES } from "./constance-pool.mjs";
import { landDecision } from "./constance-autoland.mjs";
import { riskOf, reviewPrompt, parseVerdict, route } from "./constance-firstreview.mjs";
import { sample as slotSample, append as slotAppend, read as slotRead, intervals } from "./constance-slotsampler.mjs";
import { sample as metricSample, addSample, readSamples, summarize, TARGET } from "./constance-devinmetric.mjs";
import { INSTANCES, stateDir as instStateDir, sharedDir, nextJobId, branchFor } from "./constance-instances.mjs";
import { openStore } from "./constance-jobs.mjs";
import { readGoalQueue } from "./constance-goalqueue.mjs";

const mkTmp = () => {
  for (const base of ["/var/tmp", os.tmpdir()]) {
    try { return fs.mkdtempSync(path.join(base, "constance-fakepool-metric-")); } catch {}
  }
  throw new Error("no writable temp dir");
};
const tmp = mkTmp();
const realHome = process.env.HOME;
process.env.HOME = path.join(tmp, "home");

const TICK_MS = 1000;
const REVIEW_TICKS = 2;
const MAX_TICKS = 400;
const START = 1_700_000_000_000;

// A legacy single-Constance state dir: jobs.json and goal-queue.json carry no
// instance field (as written before instances existed). The dir itself is
// instance A's state dir, so everything in it is A's history.
const base = path.join(tmp, "constance");
const stateDirs = INSTANCES.map((id) => instStateDir(id, base));
const instShared = sharedDir(base);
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
assert.equal(nextJobId(instShared, stateDirs), 369, "the shared counter seeds from the legacy dir (instance A's history)");

const task = (instance, instIdx, j) => {
  const n = instIdx * 20 + j;
  const id = `${instance}-${j + 1}`;
  return {
    id,
    instance,
    agent: "devin",
    task: `fake task ${id}`,
    report: `fake report ${id}`,
    files: [`src/${instance}/job-${j + 1}.mjs`, `shared-${n % 32}.mjs`],
    worktree: `/fake/wt/${instance}/job-${j + 1}`,
    branch: branchFor(instance, id),
    ticks: 2 + ((n * 7 + instIdx) % 6),
    guardClean: n % 9 !== 4,
    diffInsideFiles: n % 9 !== 7,
    affected: n % 9 === 2
      ? { ran: 2, passed: 1, failed: [{ test: `fake-${id}.test.mjs`, tail: "not ok\nfake failure" }] }
      : { ran: 2, passed: 2, failed: [] },
    reviewReply: n % 8 === 3
      ? "VERDICT: FAIL\nfake reviewer found a problem"
      : n % 8 === 6
        ? "I cannot decide from this diff"
        : "VERDICT: PASS\nlooks fine",
    diff: n % 10 === 5
      ? "diff --git a/bin/constance-autoland.mjs b/bin/constance-autoland.mjs\n+merge"
      : `diff --git a/src/${instance}/job-${j + 1}.mjs b/src/${instance}/job-${j + 1}.mjs\n+fake`,
    agentClaimedPass: n % 12 !== 8,
  };
};

const pool = (name, instIdx, count = 20) => ({
  name,
  queue: Array.from({ length: count }, (_, j) => task(name, instIdx, j)),
  jobs: [],
});

// One full simulation; onTick(now, ctx) fires at the end of every tick.
function runPool(instances, shared, onTick) {
  fs.mkdirSync(shared, { recursive: true });
  const allJobs = () => instances.flatMap((i) => i.jobs);
  const outcomes = new Map();
  const done = () => instances.every((i) => i.queue.length === 0 && i.jobs.every((j) => outcomes.has(j.id)));
  const decide = (job) => {
    const prompt = reviewPrompt(job, job.diff, job.report);
    assert.ok(prompt.includes("VERDICT:"), `${job.id} review prompt keeps the verdict contract`);
    const verdict = parseVerdict(job.reviewReply);
    const risky = riskOf(job, job.files, job.diff);
    const review = route({ risky: risky.risky, verdict: verdict.verdict, jobStatus: job.status, agentClaimedPass: job.agentClaimedPass });
    const landing = landDecision({ guardClean: job.guardClean, diffInsideFiles: job.diffInsideFiles, affected: job.affected, enabled: true });
    const locked = lockedFiles(allJobs(), now);
    for (const f of job.files) assert.ok(locked.has(f), `${job.id} finished files stay locked until decided`);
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
        assert.equal(release(shared, job.id), true, `${job.id} frees its pool slot when finished`);
        activity++;
      }
    }
    for (const job of allJobs()) {
      if (job.status === "finished" && !outcomes.has(job.id) && now - job.finishedAt >= REVIEW_TICKS * TICK_MS) {
        decide(job);
        activity++;
      }
    }
    while (freeSlots(allJobs(), MAX_COPIES, "devin") > 0) {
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
      const got = acquire(shared, { instance: name, jobId: spec.id, pid: process.pid, max: MAX_COPIES, now });
      assert.equal(got.ok, true, `${spec.id} acquire: ${got.reason || "ok"}`);
      inst.jobs.push({ ...spec, status: "running", startedAt: now, finishAt: now + spec.ticks * TICK_MS });
      activity++;
    }

    const running = allJobs().filter((j) => j.status === "running");
    assert.ok(running.length <= MAX_COPIES, `tick ${ticks}: ${running.length} running over the ${MAX_COPIES}-copy cap`);
    maxRunning = Math.max(maxRunning, running.length);
    for (let a = 0; a < running.length; a++) {
      for (let b = a + 1; b < running.length; b++) {
        const x = running[a], y = running[b];
        const sharedFile = x.files.find((f) => y.files.includes(f));
        assert.equal(sharedFile, undefined, `tick ${ticks}: ${x.id} and ${y.id} share ${sharedFile}`);
        assert.notEqual(x.branch, y.branch, `tick ${ticks}: ${x.id} and ${y.id} share branch ${x.branch}`);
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
  const t0 = Date.now();

  // Three instances, 20 jobs each; every tick's slot state goes through the
  // real sampler, then intervals feed the real Devin metric.
  const slotDir = path.join(tmp, "slots");
  const metricDir = path.join(tmp, "metric");
  const big = [pool("A", 0), pool("B", 1), pool("C", 2)];
  const run = runPool(big, path.join(tmp, "pool-big"), (snap) => {
    slotAppend(slotDir, slotSample({
      now: snap.now,
      running: snap.running,
      readyQueued: snap.readyQueued,
      inReview: snap.inReview,
      poolMax: MAX_COPIES,
      constanceRunning: snap.constanceRunning,
      idleCauses: snap.idleCauses,
    }));
  });

  const wts = big.flatMap((i) => i.jobs.map((j) => j.worktree));
  assert.equal(new Set(wts).size, wts.length, "two jobs share a worktree path");
  assert.equal(run.outcomes.size, 60, "every fake job reached an outcome");
  assert.equal(run.maxRunning, MAX_COPIES, "the shared pool actually filled to its cap");
  const ranByInstance = Object.fromEntries(big.map((i) => [i.name, i.jobs.length]));
  for (const name of ["A", "B", "C"]) {
    assert.ok(ranByInstance[name] >= 1, `instance ${name} ran no jobs (per-instance counts ${JSON.stringify(ranByInstance)})`);
  }

  const records = slotRead(slotDir);
  for (const r of records) {
    assert.ok(r.running <= MAX_COPIES, `slot sample at ${r.t} shows ${r.running} running over ${MAX_COPIES}`);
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

  // Old single-Constance mode: one instance still finishes every job.
  const single = [pool("A", 0)];
  const solo = runPool(single, path.join(tmp, "pool-single"));
  assert.equal(solo.outcomes.size, 20, "single-instance run did not finish every job");

  const elapsed = Date.now() - t0;
  console.log(
    `constance-fakepool-metric: ok (filledPct ${summary.filledPct}%, avgRunning ${summary.avgRunning}, ` +
    `active ${summary.activeMinutes} min, max running ${run.maxRunning}, ${run.ticks}+${solo.ticks} ticks, ${elapsed} ms)`,
  );
} finally {
  process.env.HOME = realHome;
  fs.rmSync(tmp, { recursive: true, force: true });
}
