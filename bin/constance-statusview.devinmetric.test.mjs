// constance-statusview.devinmetric.test.mjs — sampleCopiesRunning()'s
// metric.jsonl sampling (constance-statusview.mjs -> constance-devinmetric.mjs).
// One status beat with a running goal and N busy Devin copies appends one
// record to metric.jsonl in the fake state dir; a beat with no goal appends
// an inactive sample; today() then reports numbers, not "not available".
// Date.now is faked so the two beats land a minute apart — summarize()
// time-weights each sample until the next, and a zero gap measures nothing.
// Everything runs against a mktemp fake HOME + XDG_STATE_HOME under /var/tmp;
// the real home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.sampler.test.mjs: /var/tmp
// first, then /run, then ~/.cache, then os.tmpdir() — some sandboxes show the
// earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-devinmetric-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devinmetric-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CONSTANCE_NO_NOTIFY = "1";

const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });
// A fresh data.json keeps every collector read on fixture state.
fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const V = await import("./constance-statusview.mjs");
const { store, limitOf } = await import("./constance-ctx.mjs");
const { readSamples, metricFile, today } = await import("./constance-devinmetric.mjs");

const DIR = store.dir;
const PROJ = path.join(root, "proj");
fs.mkdirSync(PROJ, { recursive: true });
const MF = metricFile(DIR);

// Fake the clock so the two beats get distinct `t`s a minute apart.
const realNow = Date.now;
let fakeNow = realNow();
Date.now = () => fakeNow;

try {
  // ---- beat 1: running goal, three busy Devin copies, one finished Devin
  // job (in review), one running Grok copy the Devin metric must ignore.
  store.update((s) => {
    s.goal = { id: "g1", status: "running", dir: PROJ, text: "1. do it", startedAt: fakeNow - 1000 };
    s.jobs = [
      { id: 1, agent: "devin", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 900 },
      { id: 2, agent: "devin", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 800 },
      { id: 3, agent: "devin", copy: true, status: "waiting", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 700 },
      { id: 4, agent: "devin", status: "finished", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 600, finishedAt: fakeNow - 500 },
      { id: 5, agent: "grok", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 400 },
    ];
  });
  V.sampleCopiesRunning();

  let recs = readSamples(DIR);
  assert.equal(recs.length, 1, "one status beat appends one metric.jsonl record");
  assert.equal(recs[0].t, fakeNow);
  assert.equal(recs[0].active, true, "running goal -> active sample");
  assert.equal(recs[0].limitPaused, false);
  assert.equal(recs[0].running, 2, "two running Devin copies; the waiting one is not 'running'");
  assert.equal(recs[0].inReview, 1, "the finished Devin job waits on review");
  assert.equal(recs[0].max, limitOf("devin"));
  assert.ok(Number.isFinite(recs[0].ready), "ready is a number");

  // ---- beat 2: no goal, no jobs -> one inactive sample a minute later.
  fakeNow += 60_000;
  store.update((s) => { s.goal = null; s.jobs = []; });
  V.sampleCopiesRunning();

  recs = readSamples(DIR);
  assert.equal(recs.length, 2, "the idle beat appends a second record");
  assert.equal(recs[1].t, fakeNow);
  assert.equal(recs[1].active, false, "no goal and no jobs -> inactive sample");
  assert.equal(recs[1].running, 0);

  // ---- today(): the active beat's minute until the idle beat counts, so
  // the summary reports numbers, never "not available".
  const sum = today(DIR, fakeNow + 1000);
  assert.notEqual(sum.note, "not available", "samples exist -> a real summary");
  assert.equal(typeof sum.filledPct, "number");
  assert.equal(typeof sum.avgRunning, "number");
  assert.equal(typeof sum.activeMinutes, "number");
  assert.ok(sum.activeMinutes > 0, "the active beat's span was measured");
  assert.equal(sum.samples, 2);
} finally {
  Date.now = realNow;
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-statusview.devinmetric.test.mjs: ok");
