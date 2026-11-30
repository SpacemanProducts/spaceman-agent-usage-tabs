// Tests for bin/constance-slotsampler.mjs: the Devin-slot sampler's record
// shape, append dedup/cap, tolerant read, and gap-aware intervals.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sample, append, read, intervals, slotsFile, MAX_LINES, MAX_GAP_MS, CAUSES } from "./constance-slotsampler.mjs";
import { copiesFor } from "./constance-ramp.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slotsampler-"));
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "slotsampler-home-"));
try {
  // sample(): maps the snapshot fields and drops false/zero/unknown causes.
  const s = sample({
    now: 1234, running: 3.9, readyQueued: 1, inReview: 2, poolMax: 4,
    constanceRunning: true, limitPaused: true,
    idleCauses: { planning: 2, review: 0, fileClash: 1.7, unknown: 5, memory: 0 },
  });
  assert.equal(s.t, 1234);
  assert.equal(s.running, 3, "running is floored");
  assert.equal(s.ready, 1); assert.equal(s.review, 2); assert.equal(s.max, 4);
  assert.equal(s.constance, true); assert.equal(s.paused, true);
  assert.deepEqual(s.idle, { planning: 2, fileClash: 1 }, "zero, fractional and unknown causes dropped");

  const d = sample();
  assert.ok(Number.isFinite(d.t), "t defaults to now");
  assert.deepEqual([d.running, d.ready, d.review], [0, 0, 0]);
  assert.equal(d.max, copiesFor("devin"), "poolMax defaults to Devin's copy ceiling");
  assert.equal(d.idle, undefined, "empty idle map is omitted");
  assert.equal(d.constance, undefined); assert.equal(d.paused, undefined);
  assert.deepEqual(CAUSES, ["planning", "review", "fileClash", "emptyQueue", "ending", "memory", "limits"]);

  // append(): a record identical except t is skipped; others are stored.
  const a = sample({ now: 100, running: 1 });
  const b = sample({ now: 200, running: 1 });
  assert.equal(append(dir, a), a);
  assert.equal(append(dir, b), b, "same state, new time -> skipped");
  assert.equal(read(dir).length, 1, "only the first line was written");
  assert.equal(append(dir, sample({ now: 300, running: 2 })).running, 2);
  assert.equal(read(dir).length, 2);

  // append(): file is capped at MAX_LINES, keeping the newest.
  const f = slotsFile(dir);
  fs.writeFileSync(f, Array(MAX_LINES).fill('{"t":1,"x":1}').join("\n") + "\n");
  const last = sample({ now: 999, running: 9 });
  append(dir, last);
  const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, MAX_LINES, "trimmed back to MAX_LINES");
  assert.equal(JSON.parse(lines.at(-1)).t, 999, "newest record kept");
  assert.equal(JSON.parse(lines[0]).t, 1, "oldest prefill record dropped");

  // read(): skips torn lines, non-objects, bad t, and filters since/until.
  fs.writeFileSync(f, [
    '{"t":10,"running":1}', "not json{", "[]", '{"t":"x"}', '{"running":2}',
    '{"t":20}', '{"t":30}', "",
  ].join("\n"));
  const all = read(dir);
  assert.deepEqual(all.map((r) => r.t), [10, 20, 30], "broken lines skipped");
  assert.deepEqual(read(dir, { since: 20, until: 30 }).map((r) => r.t), [20, 30], "window inclusive");
  assert.deepEqual(read(dir, { since: 15 }).map((r) => r.t), [20, 30]);
  assert.deepEqual(read(dir, { until: 19 }).map((r) => r.t), [10]);
  assert.deepEqual(read(path.join(dir, "missing")), [], "missing file -> []");

  // intervals(): each sample holds to the next; >MAX_GAP_MS becomes record:null.
  const r0 = { t: 0 }, r1 = { t: 100 }, r2 = { t: 100 + MAX_GAP_MS + 1 }, r3 = { t: 100 + MAX_GAP_MS + 2000 };
  const spans = intervals([r3, r2, r1, r0, { t: NaN }, "junk"]);
  assert.equal(spans.length, 4, "three pairs plus one null gap span; last sample yields none");
  assert.deepEqual(spans[0], { from: 0, to: 100, record: r0 });
  assert.deepEqual(spans[1], { from: 100, to: 100 + MAX_GAP_MS, record: r1 });
  assert.deepEqual(spans[2], { from: 100 + MAX_GAP_MS, to: 100 + MAX_GAP_MS + 1, record: null }, "gap never filled");
  assert.deepEqual(spans[3], { from: 100 + MAX_GAP_MS + 1, to: 100 + MAX_GAP_MS + 2000, record: r2 });
  // A gap of exactly MAX_GAP_MS is not a gap.
  const exact = intervals([{ t: 0 }, { t: MAX_GAP_MS }]);
  assert.equal(exact.length, 1);
  assert.equal(exact[0].to, MAX_GAP_MS);
  assert.deepEqual(intervals([]), []);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(process.env.HOME, { recursive: true, force: true });
}
console.log("constance-slotsampler.test.mjs ok");
