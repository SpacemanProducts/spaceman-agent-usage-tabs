// constance-statusview.sampler.test.mjs — sampleCopiesRunning()'s slots.jsonl
// sampling. The SAMPLE_GAP_MS throttle lives in the driver's heartbeat
// (constance-driverloop.mjs), which is what calls sampleCopiesRunning(); the
// sampler itself is unthrottled and slotAppend only skips a record identical
// to the last one except its time. Date.now is faked so "past the gap" costs
// no real minute. Everything runs against a mktemp fake HOME + XDG_STATE_HOME;
// the real home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.test.mjs: /var/tmp first,
// then /run, then ~/.cache, then os.tmpdir() — some sandboxes show the
// earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-sampler-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-sampler-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CONSTANCE_NO_NOTIFY = "1";   // the progress ping never sends

const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });
// A fresh data.json keeps every collector read on fixture state.
fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

const V = await import("./constance-statusview.mjs");
const dl = await import("./constance-driverloop.mjs");
const { store, limitOf } = await import("./constance-ctx.mjs");
const { read: slotRead, sample: slotSample } = await import("./constance-slotsampler.mjs");
const { addTask } = await import("./constance-queue.mjs");

const DIR = store.dir;
const PROJ = path.join(root, "proj");
fs.mkdirSync(PROJ, { recursive: true });

// Fake the clock: heartbeat's throttle and every record's `t` read Date.now().
const realNow = Date.now;
let fakeNow = realNow();
Date.now = () => fakeNow;

// Goal state: one running Devin copy, one finished Devin job (in review), one
// running Grok copy (must NOT count — the sampler is Devin's pool only), and
// one ready queued task for the goal.
store.update((s) => {
  s.goal = { id: "g1", status: "running", dir: PROJ, text: "1. do it", startedAt: fakeNow - 1000 };
  s.jobs = [
    { id: 1, agent: "devin", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 900 },
    { id: 2, agent: "devin", status: "finished", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 800, finishedAt: fakeNow - 500 },
    { id: 3, agent: "grok", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow - 700 },
  ];
});
addTask(PROJ, { task: "the next thing", goal: "g1" }, DIR);

V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });
dl.bindDriverDeps({ remoteFile: () => path.join(DIR, "remote-status.txt") });

// keepTokens() would otherwise spawn a background folder-usage scan while a
// job runs; a fresh marker file makes refreshInBackground() a no-op.
const usageMarker = path.join(TABS, "folder-usage.json.constance-refresh");
const beat = () => { try { fs.writeFileSync(usageMarker, String(fakeNow)); } catch {} dl.heartbeat(); };
const records = () => slotRead(DIR);

try {
  // ---- beat 1: past the (initially zero) throttle -> one slots.jsonl record,
  // shaped exactly as constance-slotsampler's sample() writes it.
  beat();
  let recs = records();
  assert.equal(recs.length, 1, "first heartbeat writes one slots.jsonl record");
  assert.deepEqual(recs[0], slotSample({
    now: fakeNow, running: 1, readyQueued: 1, inReview: 1,
    poolMax: limitOf("devin"), constanceRunning: true,
  }), "record carries running/readyQueued/poolMax as sample() fields (running/ready/max)");
  assert.equal(recs[0].running, 1, "one running Devin copy; the Grok copy is ignored");
  assert.equal(recs[0].ready, 1, "the queued goal task counts as ready");
  assert.equal(recs[0].review, 1);
  assert.equal(recs[0].max, limitOf("devin"));
  assert.equal(recs[0].constance, true, "goal running -> constance flag");
  assert.equal(recs[0].paused, undefined, "goal not paused -> no paused flag");

  // ---- beat 2 inside SAMPLE_GAP_MS: throttled, nothing appended.
  fakeNow += V.SAMPLE_GAP_MS - 1;
  beat();
  assert.equal(records().length, 1, "a beat inside SAMPLE_GAP_MS writes nothing");

  // ---- beat 3 past the gap with changed state -> a second record.
  store.update((s) => { s.jobs.push({ id: 4, agent: "devin", copy: true, status: "running", goal: "g1", dir: PROJ, files: [], startedAt: fakeNow }); });
  fakeNow += 2;   // now - lastBeat > SAMPLE_GAP_MS
  beat();
  recs = records();
  assert.equal(recs.length, 2, "a beat past SAMPLE_GAP_MS samples again");
  assert.equal(recs[1].running, 2);
  assert.equal(recs[1].ready, 1);
  assert.equal(recs[1].max, limitOf("devin"));
  assert.equal(recs[1].t, fakeNow);

  // ---- sampleCopiesRunning() itself is unthrottled: an unchanged repeat is
  // deduped by slotAppend, a changed state appends one record per call.
  V.sampleCopiesRunning();
  assert.equal(records().length, 2, "identical state -> slotAppend dedup, no new line");
  store.update((s) => { s.jobs.find((j) => j.id === 4).status = "finished"; });
  V.sampleCopiesRunning();
  recs = records();
  assert.equal(recs.length, 3, "changed state -> one record per call");
  assert.equal(recs[2].running, 1, "job 4 finished: back to one running Devin copy");
  assert.equal(recs[2].review, 2, "jobs 2 and 4 now wait on review");
  assert.equal(recs[2].ready, 1);
  assert.equal(recs[2].max, limitOf("devin"));
} finally {
  Date.now = realNow;
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-statusview.sampler.test.mjs: ok");
