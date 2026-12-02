// constance-driverloop.pausereason.test.mjs — the paused-goal reason rules:
//   (a) every paused cycle rewrites goal.pauseReason to the CURRENT reason and
//       logs 'paused' only when the text changes (the wallPlan wait branch and
//       the p.mode==="stop" branch used to keep or log a stale one),
//   (b) wall.json records the brain that hit it; a wall whose brain differs
//       from the goal's brainId is ignored and deleted, and a reset more than
//       24 h out is shown with its date (wallClock),
//   (c) a Claude sign-in the collector flagged loginExpired pauses her with
//       exactly "Claude sign-in expired: open Claude Code once".
// The unit half drives constance-wall.mjs/constance-resume.mjs directly; the
// e2e half runs the real driver (constance.mjs drive) in makeWorld()s with
// fake agents only — no real claude, no real home, no keyring.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeWall, readWall, wallFile, wallClock, clock, wallForBrain } from "./constance-wall.mjs";
import { resumePlan } from "./constance-resume.mjs";
import { makeWorld } from "./constance-testkit.mjs";

// ---------------------------------------------------------------- unit: wallClock
const nowU = Date.UTC(2026, 11, 2, 12);
assert.equal(wallClock(nowU + 3600e3, nowU), clock(nowU + 3600e3), "inside a day: clock time only");
assert.equal(wallClock(nowU + 24 * 3600e3, nowU), clock(nowU + 24 * 3600e3), "exactly 24 h out: still clock only");
assert.match(wallClock(nowU + 24 * 3600e3 + 1, nowU), /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [AP]M$/,
  "more than 24 h out: the date shows (e.g. 'Sat 5 Dec, 5:00 PM')");
assert.equal(wallClock(nowU - 3600e3, nowU), clock(nowU - 3600e3), "a past reset stays clock-only");
assert.equal(wallClock(NaN, nowU), clock(NaN), "an unreadable time is unchanged");

// ---------------------------------------------------------------- unit: brain-tagged walls
const udir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-wallbrain-"));
try {
  const untilU = nowU + 3600e3;
  writeWall(udir, { until: untilU, stated: true, text: "x", brain: "claude" }, nowU);
  assert.equal(JSON.parse(fs.readFileSync(wallFile(udir), "utf8")).brain, "claude", "writeWall records the brain");
  assert.equal(readWall(udir, nowU).brain, "claude", "no jobs.json: can't prove it stale, kept");
  fs.writeFileSync(path.join(udir, "jobs.json"), JSON.stringify({ goal: { brainId: "grok" }, jobs: [] }));
  assert.equal(readWall(udir, nowU), null, "a wall from another brain reads as no wall");
  assert.ok(!fs.existsSync(wallFile(udir)), "and the stale wall.json is deleted");
  // The old format (no brain field) counts as the current brain's.
  writeWall(udir, { until: untilU, stated: true, text: "x" }, nowU);
  assert.equal(readWall(udir, nowU).until, untilU, "a brainless wall.json is the current brain's");
  assert.ok(fs.existsSync(wallFile(udir)), "a brainless wall is not deleted");
  // The goal's own brain's wall stands.
  writeWall(udir, { until: untilU, stated: true, text: "x", brain: "grok" }, nowU);
  assert.equal(readWall(udir, nowU).brain, "grok", "the current brain's own wall stands");
  // wallForBrain on an already-parsed wall (what the driver feeds resumePlan).
  assert.equal(wallForBrain(udir, { until: untilU, brain: "claude" }), null, "parsed foreign wall: ignored and deleted");
  assert.ok(!fs.existsSync(wallFile(udir)));
  writeWall(udir, { until: untilU, stated: true, text: "x", brain: "grok" }, nowU);
  assert.equal(wallForBrain(udir, { until: untilU, brain: "grok" }).brain, "grok", "parsed own wall: kept");
} finally { fs.rmSync(udir, { recursive: true, force: true }); }

// ---------------------------------------------------------------- unit: resumePlan brain check
const gWall = { status: "paused", pauseReason: "Claude said it hit its limit; paused until x.", brainId: "claude" };
const foreign = { until: nowU + 3600e3, brain: "grok" };
assert.equal(resumePlan({ wall: foreign, now: nowU, goalStatus: gWall }).action, "none", "another brain's wall isn't hers");
assert.equal(resumePlan({ wall: { ...foreign, brain: "claude" }, now: nowU, goalStatus: gWall }).action, "wait", "her own brain's wall waits");
assert.equal(resumePlan({ wall: { until: nowU + 3600e3 }, now: nowU, goalStatus: gWall }).action, "wait", "old format: the current brain's");
assert.equal(resumePlan({ wall: foreign, now: nowU, goalStatus: { status: "paused", pauseReason: "Claude said it hit its limit; paused until x." } }).action, "wait",
  "a goal with no brainId can't disprove the match: the wall stands");
assert.equal(resumePlan({ wall: foreign, now: nowU, goalStatus: { ...gWall, brainId: "grok" } }).action, "wait",
  "goal switched to the wall's brain: it is hers now");

// ================================================================ e2e: the real driver
const CONSTANCE_DIR = (w) => path.join(w.tabs, "constance");
const wallPath = (w) => path.join(CONSTANCE_DIR(w), "wall.json");
const jobsPath = (w) => path.join(CONSTANCE_DIR(w), "jobs.json");
const pausedLogs = (w) => w.status().log.filter((e) => e.kind === "paused").map((e) => e.text);

// -- World A: her own brain hits the wall with a reset more than a day out.
// The pause reason must carry the date, wall.json must name the brain, and a
// wall left by a different brain must be ignored so she resumes.
async function worldWall() {
  const w = makeWorld("constance-pausedwall-");
  try {
    const settingsFile = path.join(w.tabs, "settings.json");
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, "utf8")), constanceBrain: "claude" }));
    w.env.CONSTANCE_WAIT_TICK_MS = "200";
    // Fake Constance: always hits the 5-hour limit, reset ~3 days out (always
    // more than 24 h away, always inside statedReset's 8-day cap).
    fs.writeFileSync(path.join(w.bin, "claude"), `#!/bin/bash\necho "You've hit your 5-hour limit · resets $(date -u -d '+3 days' '+%b %-d, 5pm (UTC)')"; exit 1\n`, { mode: 0o755 });
    w.writeData(0.1);
    const r = w.run("start", "--goal", "1. add one", "--dir", w.repo);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(await w.until(() => { const g = w.status().goal; return g && g.status === "paused" && /hit its limit/.test(g.pauseReason || ""); }, 90000),
      "the limit hit pauses her: " + JSON.stringify(w.status().goal));
    const g1 = w.status().goal;
    assert.match(g1.pauseReason, /paused until [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [AP]M/,
      "a reset more than a day out shows its date (e.g. 'Sat 5 Dec, 5:00 PM'): " + g1.pauseReason);
    assert.match(g1.pauseReason, /^Claude said it hit its limit/, "the wall reason keeps its prefix");
    const wall = JSON.parse(fs.readFileSync(wallPath(w), "utf8"));
    assert.equal(wall.brain, "claude", "wall.json records the brain that hit it");
    assert.ok(pausedLogs(w).some((t) => /[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2},/.test(t)), "the 'paused' log carries the same dated reason");
    // The same wall keeps her paused: nothing may resume or rewrite it away.
    assert.ok(fs.existsSync(wallPath(w)), "the wall still stands");
    // Now the goal's brain moves on (the owner flipped brains): the old wall is
    // another brain's, so the driver ignores and deletes it and she resumes.
    // The edit is atomic and repeated each poll in case a sweep rewrote the file.
    const flipBrain = () => {
      try {
        const jobs = JSON.parse(fs.readFileSync(jobsPath(w), "utf8"));
        if (jobs.goal && jobs.goal.brainId !== "grok") {
          jobs.goal.brainId = "grok";
          const tmp = jobsPath(w) + ".flip.tmp";
          fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2) + "\n");
          fs.renameSync(tmp, jobsPath(w));
        }
      } catch {}
    };
    flipBrain();
    assert.ok(await w.until(() => { flipBrain(); return w.status().log.some((e) => e.kind === "resumed"); }, 90000),
      "a wall from another brain is ignored and she resumes: " + JSON.stringify(w.status().log.slice(-8)));
    assert.ok(!fs.existsSync(wallPath(w)) || JSON.parse(fs.readFileSync(wallPath(w), "utf8")).brain === "claude",
      "wall.json is either gone or re-written by the current brain");
  } finally {
    w.run("stop");
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// -- World B: readings stops and the sign-in-expired pause reason.
async function worldReasons() {
  const w = makeWorld("constance-pausedreasons-");
  try {
    const settingsFile = path.join(w.tabs, "settings.json");
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, "utf8")), constanceBrain: "claude" }));
    w.env.CONSTANCE_WAIT_TICK_MS = "200";
    fs.writeFileSync(path.join(w.bin, "claude"), "#!/bin/bash\necho done; exit 0\n", { mode: 0o755 });
    const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
    const writeB = (claude) => fs.writeFileSync(path.join(w.tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
      { id: "claude", name: "Claude Code", installed: true, signedIn: true, ...claude },
      { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
      { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
      { id: "copilot", installed: true, signedIn: true, limits: [{ title: "Monthly", percent: 0.1 }] }] }));
    const sess = (pct) => ({ title: "Session", percent: pct, resetsAt: soon(4) });
    const wk = (pct) => ({ title: "Weekly", percent: pct, resetsAt: soon(100) });
    const fetched = () => Date.now();

    // A readings stop pauses her; with no loginExpired flag the reason is the
    // ordinary one (the non-triggering case).
    writeB({ limits: [sess(0.95), wk(0.1)], limitsFetchedAt: fetched() });
    const r = w.run("start", "--goal", "1. add one", "--dir", w.repo);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(await w.until(() => { const g = w.status().goal; return g && g.status === "paused" && /Session at 95%/.test(g.pauseReason || ""); }, 90000),
      "the 95% reading pauses her: " + JSON.stringify(w.status().goal));
    assert.equal(pausedLogs(w).length, 1, "one 'paused' line for the first stop: " + JSON.stringify(pausedLogs(w)));

    // The cause changes (Session -> Weekly): the stored reason follows and a
    // NEW 'paused' line is logged — the old code logged only once per pause.
    writeB({ limits: [sess(0.1), wk(0.95)], limitsFetchedAt: fetched() });
    assert.ok(await w.until(() => /Weekly at 95%/.test(w.status().goal?.pauseReason || ""), 90000),
      "the reason follows the new cause: " + JSON.stringify(w.status().goal));
    assert.ok(pausedLogs(w).some((t) => /Weekly at 95%/.test(t)), "a changed reason logs a new 'paused' line: " + JSON.stringify(pausedLogs(w)));

    // No readable limits + the collector's loginExpired flag: the exact line.
    writeB({ limits: [], loginExpired: true });
    assert.ok(await w.until(() => w.status().goal?.pauseReason === "Claude sign-in expired: open Claude Code once", 90000),
      "loginExpired flips the reason to the exact string: " + JSON.stringify(w.status().goal));
    assert.ok(pausedLogs(w).includes("Claude sign-in expired: open Claude Code once"), "the 'paused' log says the same");

    // Ordinary input must NOT trigger it: the flag cleared, still no reading.
    writeB({ limits: [], loginExpired: false });
    assert.ok(await w.until(() => /Waiting for a current reading/.test(w.status().goal?.pauseReason || ""), 90000),
      "with the flag cleared the generic waiting reason is back: " + JSON.stringify(w.status().goal));
    assert.ok(!/sign-in expired/.test(w.status().goal.pauseReason), "no sign-in wording without the flag");

    // A current reading under the line resumes her (the fake brain then finishes
    // the goal in seconds, so the 'resumed' log line is the durable proof).
    writeB({ limits: [sess(0.1), wk(0.1)], limitsFetchedAt: fetched() });
    assert.ok(await w.until(() => w.status().log.some((e) => e.kind === "resumed"), 90000),
      "she picks the goal up again on a current reading: " + JSON.stringify(w.status().log.slice(-8)));
  } finally {
    w.run("stop");
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const settled = await Promise.allSettled([worldWall(), worldReasons()]);
for (const [i, s] of settled.entries()) {
  if (s.status === "rejected") throw s.reason;
}
console.log("constance-driverloop.pausereason: ok");
