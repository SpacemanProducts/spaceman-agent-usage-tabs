// constance-stuck.history.test.mjs — item 13: quiet/slow limits derived from an
// agent's own job history (limitsFor) and how assessJob/finishJob use them.
// Devin's quiet floor is at least 45 minutes, a job quiet for 30 minutes is not
// flagged under those limits, the flag clears when the job finishes, and an
// agent with no history falls back to the module's defaults.
// Pure helpers only; no agent is launched and nothing touches the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// mktemp fake HOME + XDG_STATE_HOME under /var/tmp (else /run, then os.tmpdir())
// before the module import, removed in finally.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-stuckhist-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-stuckhist-"));
fs.mkdirSync(path.join(root, "home"), { recursive: true });
process.env.HOME = path.join(root, "home");
process.env.XDG_STATE_HOME = path.join(root, "state");

const stuck = await import("./constance-stuck.mjs");

const MIN = 60e3, nowU = 1_000_000_000_000;

try {
  // ---- Devin's quiet limit is at least 45 minutes, from its history.
  // Enough finished jobs (>= MIN_HISTORY) so the limits come from history, not
  // just the floor; small recorded quiet gaps must still never drop Devin below 45.
  const devinHistory = {
    durations: [50 * MIN, 55 * MIN, 60 * MIN, 58 * MIN, 62 * MIN, 60 * MIN, 57 * MIN, 61 * MIN, 59 * MIN, 63 * MIN],
    quietGaps: [1 * MIN, 2 * MIN, 1 * MIN, 3 * MIN, 2 * MIN, 1 * MIN, 2 * MIN, 1 * MIN, 2 * MIN, 1 * MIN],
  };
  const dl = stuck.limitsFor("devin", devinHistory);
  assert.equal(dl.jobs, 10);
  assert.ok(dl.quietMs >= 45 * MIN, `devin quietMs ${dl.quietMs} >= 45 min`);
  assert.equal(dl.quietMs, stuck.DEVIN_QUIET_FLOOR_MS, "quiet gaps smaller than the floor still floor at 45 min for devin");
  // Case-insensitive agent match.
  assert.ok(stuck.limitsFor("Devin", devinHistory).quietMs >= 45 * MIN);

  // ---- A job quiet for 30 minutes is not flagged under Devin's limits.
  {
    const job = { id: 1, status: "running", startedAt: nowU - 90 * MIN };
    const r = stuck.assessJob(job, { now: nowU, limits: dl, activityAt: nowU - 30 * MIN, procAlive: true });
    assert.equal(r.quiet, false, "30 min quiet < devin's 45 min quiet limit");
    assert.equal(r.stuck, false, "not flagged stuck");
    // Sanity: past the limit the same job is flagged quiet.
    const r2 = stuck.assessJob(job, { now: nowU, limits: dl, activityAt: nowU - 46 * MIN, procAlive: true });
    assert.equal(r2.quiet, true);
    assert.equal(r2.stuck, true);
  }

  // ---- A flagged job's stuck flag clears when it finishes (finishJob).
  {
    const job = { id: 2, status: "running", startedAt: nowU - 90 * MIN, stuck: { reason: "quiet for 46 min" }, activity: { sig: "s", at: 1, checkedAt: 2 } };
    const r = stuck.assessJob(job, { now: nowU, limits: dl, activityAt: nowU - 46 * MIN, procAlive: true });
    assert.equal(r.stuck, true, "precondition: flagged before finishing");
    stuck.finishJob(job, { now: nowU });
    assert.equal(job.status, "finished");
    assert.equal(job.stuck, undefined, "stuck flag cleared on finish");
    assert.equal(stuck.assessJob(job, { now: nowU, limits: dl }).stuck, false, "a finished job is never stuck");
  }

  // ---- An agent with no history falls back to the module's defaults.
  {
    for (const h of [null, undefined, {}, [], { agents: {} }]) {
      const l = stuck.limitsFor("grok", h);
      assert.equal(l.jobs, 0, `no history -> 0 jobs for ${JSON.stringify(h)}`);
      assert.equal(l.quietMs, stuck.QUIET_FLOOR_MS, "quiet limit falls back to the module default floor");
      assert.equal(l.slowMs, null, "no history -> no slow limit");
    }
    // And assessJob without limits falls back to IDLE_MS.
    const job = { id: 3, status: "running", startedAt: nowU - 40 * MIN };
    const r = stuck.assessJob(job, { now: nowU, activityAt: nowU - 16 * MIN, procAlive: true });
    assert.equal(r.quiet, true, "16 min quiet >= default IDLE_MS");
    assert.equal(r.stuck, true);
    const r2 = stuck.assessJob(job, { now: nowU, activityAt: nowU - 14 * MIN, procAlive: true });
    assert.equal(r2.quiet, false, "14 min quiet < default IDLE_MS");
  }

  console.log("constance-stuck.history: ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
