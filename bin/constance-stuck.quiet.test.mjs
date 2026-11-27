// constance-stuck.quiet.test.mjs — item 13: the quiet (low-noise) stuck rules.
// Devin's quiet floor is at least 45 minutes, each agent's slow/quiet limits come
// from its own scorecard history, the owner is notified once per job and only for
// a likely-real case (quiet AND slow together, or the process gone without a done
// file), the stuck flag clears when the job finishes, and false alarms are counted.
// The end-to-end part runs the real checkStuck() against a mktemp fake HOME +
// XDG_STATE_HOME with fake `grok`/`devin` CLIs and a fake notify-send on PATH;
// no real agent is launched and the real home is never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

// Same scratch-root order as constance-testkit.mjs / constance-stuckrun.test.mjs:
// /var/tmp first, then /run, then ~/.cache, then os.tmpdir().
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-stuckquiet-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-stuckquiet-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
// Every sweep re-checks: the once-per-job rule must come from stuckNotified,
// not from the 30 s activity gap.
process.env.CONSTANCE_STUCK_CHECK_MS = "0";

// Fake notify-send first on PATH: records every call, never shows anything.
const bindir = path.join(root, "bin");
fs.mkdirSync(bindir, { recursive: true });
const notifyLog = path.join(root, "notify.log");
fs.writeFileSync(path.join(bindir, "notify-send"), `#!/bin/sh\necho "$@" >> "${notifyLog}"\n`, { mode: 0o755 });
// Fake agent CLIs: `exec -a` puts the agent name in argv[0], so /proc/<pid>/cmdline
// names it — alive(pid, cli) sees a live worker without launching a real agent.
const procs = {};
for (const name of ["grok", "devin"]) {
  procs[name] = spawn("bash", ["-c", `exec -a ${name} sleep 300`], { stdio: "ignore" });
}
process.env.PATH = `${bindir}${path.delimiter}${process.env.PATH || ""}`;

const stuck = await import("./constance-stuck.mjs");
const { checkStuck } = await import("./constance-stuckrun.mjs");
const { store } = await import("./constance-ctx.mjs");

const MIN = 60e3, nowU = 1_000_000_000_000;
const notifyCalls = () => (fs.existsSync(notifyLog) ? fs.readFileSync(notifyLog, "utf8").trim().split("\n").filter(Boolean) : []);

try {
  // ---- Devin's quiet limit is at least 45 minutes (constance-stuck.mjs floors)
  assert.ok(stuck.DEVIN_QUIET_FLOOR_MS >= 45 * MIN, "Devin quiet floor is exported and >= 45 min");
  assert.equal(stuck.DEVIN_QUIET_FLOOR_MS, 45 * MIN);
  assert.equal(stuck.QUIET_FLOOR_MS, 15 * MIN, "other agents keep the 15 min floor");
  for (const h of [
    [],
    [5 * MIN, 10 * MIN, 5 * MIN, 20 * MIN, 5 * MIN, 5 * MIN, 8 * MIN, 6 * MIN, 5 * MIN, 5 * MIN],
    { durations: [60 * MIN, 61 * MIN, 59 * MIN, 60 * MIN, 60 * MIN], quietGaps: [50 * MIN, 55 * MIN, 50 * MIN, 60 * MIN, 50 * MIN] },
  ]) {
    const l = stuck.limitsFor("devin", h);
    assert.ok(l.quietMs >= 45 * MIN, `devin quietMs ${l.quietMs} >= 45 min for history ${JSON.stringify(h).slice(0, 60)}`);
  }
  assert.ok(stuck.limitsFor("Devin", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => m * MIN)).quietMs >= 45 * MIN, "devin match is case-insensitive");
  assert.equal(stuck.limitsFor("grok", []).quietMs, stuck.QUIET_FLOOR_MS, "non-devin agents stay at the 15 min floor");

  // ---- Limits come from the agent's own scorecard history.
  const mkRecent = (ms, n = 10) => Array.from({ length: n }, (_, i) => ({ job: i + 1, verdict: "accept", tokens: null, ms, files: 1, at: i }));
  const card = {
    agents: {
      devin: { jobs: 10, accepted: 9, sentBack: 1, tokensSum: 0, tokensN: 0, msSum: 10 * 60 * MIN, msN: 10, recent: mkRecent(60 * MIN) },
      grok: { jobs: 10, accepted: 9, sentBack: 1, tokensSum: 0, tokensN: 0, msSum: 10 * 10 * MIN, msN: 10, recent: mkRecent(10 * MIN) },
    },
    seen: [],
  };
  const dl = stuck.limitsFor("devin", card), gl = stuck.limitsFor("grok", card);
  assert.equal(dl.jobs, 10); assert.equal(gl.jobs, 10);
  assert.equal(dl.slowMs, Math.max(60 * MIN * 1.5, 2 * 60 * MIN), "devin slow limit from devin's own durations");
  assert.equal(gl.slowMs, Math.max(10 * MIN * 1.5, 2 * 10 * MIN), "grok slow limit from grok's own durations");
  assert.ok(dl.slowMs > gl.slowMs, "each agent gets its own history, not a shared one");
  assert.equal(dl.quietMs, stuck.DEVIN_QUIET_FLOOR_MS);
  assert.equal(gl.quietMs, stuck.QUIET_FLOOR_MS);
  const nl = stuck.limitsFor("codex", card);
  assert.equal(nl.jobs, 0);
  assert.equal(nl.slowMs, null, "an agent with no scorecard row gets no slow limit");
  assert.equal(nl.quietMs, stuck.QUIET_FLOOR_MS, "and the plain quiet floor");
  // Swapping the histories swaps the limits: nothing leaks between agents.
  const swapped = stuck.limitsFor("devin", { agents: { devin: card.agents.grok } });
  assert.equal(swapped.slowMs, gl.slowMs);

  // ---- assessJob: notify is only for the likely-real cases.
  const lim = { slowMs: 20 * MIN, quietMs: 15 * MIN };
  const jrun = (over = {}) => ({ id: 1, status: "running", startedAt: nowU - 30 * MIN, ...over });
  let r = stuck.assessJob(jrun(), { now: nowU, limits: lim, activityAt: nowU - 16 * MIN, procAlive: true });
  assert.deepEqual([r.stuck, r.quiet, r.slow, r.gone, r.notify], [true, true, true, false, true], "quiet AND slow notifies");
  r = stuck.assessJob(jrun({ startedAt: nowU - 17 * MIN }), { now: nowU, limits: lim, activityAt: nowU - 16 * MIN, procAlive: true });
  assert.deepEqual([r.stuck, r.notify], [true, false], "quiet alone: card flagged, owner not told");
  r = stuck.assessJob(jrun(), { now: nowU, limits: lim, activityAt: nowU, procAlive: true });
  assert.deepEqual([r.stuck, r.notify], [true, false], "slow alone but active: flagged, silent");
  r = stuck.assessJob(jrun({ startedAt: nowU - 10 * MIN }), { now: nowU, limits: lim, activityAt: nowU - 1 * MIN, procAlive: true });
  assert.equal(r.stuck, false, "neither quiet nor slow: clean");
  r = stuck.assessJob(jrun({ startedAt: nowU - 2 * MIN }), { now: nowU, limits: lim, activityAt: nowU, procAlive: false, doneFile: false });
  assert.equal(r.gone, true);
  assert.equal(r.notify, true, "process gone without a done file notifies even when fast and active");
  r = stuck.assessJob(jrun({ startedAt: nowU - 2 * MIN }), { now: nowU, limits: lim, activityAt: nowU, procAlive: false, doneFile: true });
  assert.equal(r.notify, false, "a done file means it finished, not stuck");

  // ---- The stuck flag clears when the job finishes (finishJob).
  {
    const j = { id: 7, status: "running", startedAt: nowU - 30 * MIN, stuck: { reason: "x" }, activity: { sig: "s", at: 1, checkedAt: 2 } };
    stuck.finishJob(j, { now: nowU });
    assert.equal(j.status, "finished");
    assert.equal(j.finishedAt, nowU);
    assert.equal(j.stuck, undefined, "stuck flag cleared on finish");
    assert.equal(j.activity, undefined, "activity record cleared on finish");
    assert.equal(j.doneSource, "done-file");
    assert.equal(stuck.assessJob(j, { now: nowU, limits: lim }).stuck, false, "a finished job is never stuck");
  }

  // ---- False alarms are counted, once per job id.
  {
    const fin = (id, over = {}) => ({ id, status: "finished", finishedAt: nowU, doneSource: "done-file", ...over });
    const jobs = [
      fin(1, { stuck: { reason: "x" } }),                                // flagged, finished by itself
      fin(2),                                                            // never flagged
      fin(3, { stuck: { reason: "x" }, handedFrom: { agent: "claude" } }), // Opus took it: not hers
      fin(4, { stuck: { reason: "x" }, stoppedAt: nowU }),                // stopped
      fin(5, { doneSource: "exit", source: "exit", stuck: { reason: "x" } }), // finished on exit, no done file
      { id: 6, status: "running", stuck: { reason: "x" } },               // still running
      fin(7, { doneFile: true, stuck: { reason: "x" } }),                 // doneFile marker
      fin(1, { stuck: { reason: "x" } }),                                 // same id twice: counts once
    ];
    assert.equal(stuck.falseAlarms(jobs), 2, "jobs 1 and 7");
    const rec = stuck.recordFalseAlarm(fin(9, { stuck: { reason: "x" } }), nowU);
    assert.equal(rec.stuck, undefined);
    assert.equal(rec.stuckFalseAlarm.at, nowU);
    assert.equal(stuck.falseAlarms([rec]), 1, "the stamp keeps it countable after stuck clears");
    assert.equal(stuck.falseAlarms([]), 0);
    assert.equal(stuck.falseAlarms(null), 0);
  }

  // ================= end to end: the real checkStuck() on a fake state dir =====
  // Scorecard history: grok's reviewed jobs average ~10 min, devin's ~60 min.
  // limitsFor() turns that into grok slowMs 20 min / quietMs 15 min and
  // devin slowMs 120 min / quietMs 45 min — the quiet floors from the first block.
  fs.writeFileSync(path.join(store.dir, "scorecard.json"), JSON.stringify({
    agents: card.agents, seen: [],
  }));

  const mkJobDir = (id) => {
    const dir = fs.mkdtempSync(path.join(root, `job${id}-`));
    const log = path.join(root, `job${id}.log`);
    fs.writeFileSync(log, "");
    return { dir, log, sig: stuck.activitySignature(dir, log) };
  };
  const mkRunning = (id, agent, { ageMin, quietMin }) => {
    const { dir, log, sig } = mkJobDir(id);
    return {
      id, agent, status: "running", dir, log, files: [], prompt: "do x",
      pid: procs[agent].pid,
      startedAt: Date.now() - ageMin * MIN,
      activity: { sig, at: Date.now() - quietMin * MIN, checkedAt: Date.now() },
    };
  };
  // Job 1 (grok): quiet 16 min AND running 25 min > its 20 min slow limit -> notify.
  // Job 2 (devin): quiet 20 min < its 45 min floor, running 30 min < its 120 min slow limit -> clean.
  // Job 3 (grok): quiet 16 min but only 17 min in < its 20 min slow limit -> flagged, silent.
  const jobs = [
    mkRunning(1, "grok", { ageMin: 25, quietMin: 16 }),
    mkRunning(2, "devin", { ageMin: 30, quietMin: 20 }),
    mkRunning(3, "grok", { ageMin: 17, quietMin: 16 }),
  ];
  store.update((s) => { s.jobs = jobs; return s; });

  checkStuck();
  let calls = notifyCalls();
  assert.equal(calls.length, 1, "exactly one notification: only the likely-real case");
  assert.match(calls[0], /Job 1 looks stuck/);
  assert.match(calls[0], /quiet for 16 min/);
  let stored = store.read().jobs;
  const j1 = stored.find((j) => j.id === 1), j2 = stored.find((j) => j.id === 2), j3 = stored.find((j) => j.id === 3);
  assert.ok(j1.stuck, "job 1 flagged stuck");
  assert.ok(j1.stuckNotified, "job 1 marked notified");
  assert.equal(j2.stuck, undefined, "devin's 45 min quiet floor and 120 min slow limit keep it clean");
  assert.ok(j3.stuck, "job 3 flagged stuck (quiet alone still shows on the card)");
  assert.equal(j3.stuckNotified, undefined, "but quiet alone never notifies");

  // A second sweep must not notify again for the same job.
  checkStuck();
  assert.equal(notifyCalls().length, 1, "no repeat notification for job 1");
  stored = store.read().jobs;
  assert.ok(stored.find((j) => j.id === 3).stuck, "job 3 still flagged, still silent");

  // A job that recovers loses the flag on the next sweep.
  const sig1 = stored.find((j) => j.id === 1).activity.sig;
  store.update((s) => {
    const x = s.jobs.find((k) => k.id === 1);
    x.startedAt = Date.now();
    x.activity = { sig: sig1, at: Date.now(), checkedAt: Date.now() };
    return s;
  });
  checkStuck();
  assert.equal(store.read().jobs.find((j) => j.id === 1).stuck, undefined, "recovered job's stuck flag cleared");

  // A flagged job that then finishes by itself is a counted false alarm: the
  // stuckFalseAlarm stamp survives finishJob clearing `stuck`.
  const fa = stuck.recordFalseAlarm(
    stuck.finishJob({ id: 4, status: "running", startedAt: Date.now() - 30 * MIN, stuck: { reason: "x" }, doneSource: undefined }, { now: Date.now(), doneFile: true }),
    Date.now(),
  );
  assert.equal(fa.stuck, undefined);
  assert.equal(stuck.falseAlarms([fa]), 1, "false alarm counted after finish");

  console.log("constance-stuck.quiet: ok");
} finally {
  for (const p of Object.values(procs)) { try { p.kill(); } catch {} }
  fs.rmSync(root, { recursive: true, force: true });
}
