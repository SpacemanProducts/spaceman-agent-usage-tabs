// Fake-pool integration: three Constance instances (A/B/C) each drain 20 fake
// jobs through the real slot, pool, auto-land and first-review modules. A fake
// clock drives finishes; the shared pool caps live sessions at 10, lockedFiles
// keeps finished work off-limits until it lands or goes back, and every job
// must end landed or routed to the lead. All state lives in a mktemp dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freeSlots, lockedFiles, runningSessions } from "./constance-slots.mjs";
import { acquire, release, nextInstance, MAX_COPIES } from "./constance-pool.mjs";
import { landDecision } from "./constance-autoland.mjs";
import { riskOf, reviewPrompt, parseVerdict, route } from "./constance-firstreview.mjs";

const mkTmp = () => {
  for (const base of ["/var/tmp", os.tmpdir()]) {
    try { return fs.mkdtempSync(path.join(base, "constance-fakepool-")); } catch {}
  }
  throw new Error("no writable temp dir");
};
const tmp = mkTmp();
const realHome = process.env.HOME;
process.env.HOME = path.join(tmp, "home");
let ticks = 0;
let maxRunning = 0;
let elapsed = 0;

try {
  fs.mkdirSync(process.env.HOME, { recursive: true });
  const shared = path.join(tmp, "pool");
  fs.mkdirSync(shared, { recursive: true });
  const TICK_MS = 1000;
  const REVIEW_TICKS = 2;
  const MAX_TICKS = 400;
  const START = 1_700_000_000_000;
  let now = START;
  const t0 = Date.now();

  const task = (instance, instIdx, j) => {
    const n = instIdx * 20 + j;
    const id = `${instance}-${j + 1}`;
    return {
      id,
      instance,
      agent: "devin",
      task: `fake task ${id}`,
      report: `fake report ${id}`,
      files: [`src/${instance}/job-${j + 1}.mjs`, `shared-${n % 12}.mjs`],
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

  const instances = ["A", "B", "C"].map((name, instIdx) => ({
    name,
    queue: Array.from({ length: 20 }, (_, j) => task(name, instIdx, j)),
    jobs: [],
  }));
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
  let stalled = 0;

  for (ticks = 1; ticks <= MAX_TICKS && !done(); ticks++) {
    now += TICK_MS;
    let launched = 0;
    let finishedNow = 0;
    let decidedNow = 0;

    for (const job of allJobs()) {
      if (job.status === "running" && job.finishAt <= now) {
        job.status = "finished";
        job.finishedAt = now;
        assert.equal(release(shared, job.id), true, `${job.id} frees its pool slot when finished`);
        finishedNow++;
      }
    }
    for (const job of allJobs()) {
      if (job.status === "finished" && !outcomes.has(job.id) && now - job.finishedAt >= REVIEW_TICKS * TICK_MS) {
        decide(job);
        decidedNow++;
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
      assert.ok(got.running <= MAX_COPIES, `${spec.id} acquire reported ${got.running} running`);
      inst.jobs.push({ ...spec, status: "running", startedAt: now, finishAt: now + spec.ticks * TICK_MS });
      launched++;
    }

    const running = allJobs().filter((j) => j.status === "running");
    const sessions = runningSessions(allJobs(), "devin");
    assert.ok(sessions <= MAX_COPIES, `tick ${ticks}: ${sessions} sessions over the pool cap`);
    assert.equal(running.length, sessions, `tick ${ticks}: session count and running jobs disagree`);
    maxRunning = Math.max(maxRunning, running.length);
    for (let a = 0; a < running.length; a++) {
      for (let b = a + 1; b < running.length; b++) {
        const sharedFile = running[a].files.find((f) => running[b].files.includes(f));
        assert.equal(sharedFile, undefined, `tick ${ticks}: ${running[a].id} and ${running[b].id} share ${sharedFile}`);
      }
    }

    if (launched + finishedNow + decidedNow === 0) {
      stalled++;
      assert.ok(stalled <= REVIEW_TICKS + 5, `simulation stalled at tick ${ticks} with work left`);
    } else {
      stalled = 0;
    }
  }

  assert.ok(done(), `simulation ended with ${ticks} ticks before every job landed or went to the lead`);
  assert.equal(maxRunning, MAX_COPIES, "the shared pool actually filled to its cap");
  const landed = [...outcomes.values()].filter((v) => v === "landed").length;
  const lead = outcomes.size - landed;
  assert.equal(outcomes.size, 60, "every fake job reached an outcome");
  assert.ok(landed > 0 && lead > 0, `expected both outcomes, got ${landed} landed / ${lead} lead`);
  elapsed = Date.now() - t0;
} finally {
  process.env.HOME = realHome;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`constance-fakepool: ok (${ticks} ticks, max running ${maxRunning}, ${elapsed} ms)`);
