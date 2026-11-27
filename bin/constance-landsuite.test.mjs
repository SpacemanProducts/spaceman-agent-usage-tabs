// Constance land-suite watchdog unit tests: due() counts landings and fires on
// every 10th, carrying the remainder; culprit() bisects fake runTests results
// for the first bad merge; plan() builds the revert/flag/log payload.
// Everything runs against scratch dirs under /var/tmp — never the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-landsuite-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const { due, culprit, plan } = await import("./constance-landsuite.mjs");
const EVERY = 10;

const stateDir = (name) => path.join(root, name);
const readState = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "landsuite.json"), "utf8"));

// due(): one landing at a time — fires on every 10th, carries the remainder.
{
  const dir = stateDir("count");
  for (let i = 1; i < EVERY; i++) assert.equal(due(dir, { landedSinceLastRun: 1 }), false, `landing ${i}`);
  assert.equal(due(dir, { landedSinceLastRun: 1 }), true, "the 10th fires");
  assert.equal(readState(dir).sinceLast, 0, "remainder after a clean 10 is zero");
  for (let i = 0; i < 3; i++) due(dir, { landedSinceLastRun: 1 });
  assert.equal(due(dir, { landedSinceLastRun: 12 }), true, "a batch of 12 crosses the window");
  assert.equal(readState(dir).sinceLast, 5, "remainder carries into the next window");
  assert.equal(due(dir, { landedSinceLastRun: 5 }), true, "remainder + 5 hits the next window");
}

// due(): no options, junk counts and a missing state dir all count as zero
// landings and write nothing.
{
  const dir = stateDir("defaults");
  assert.equal(due(dir), false, "no options object");
  assert.equal(due(dir, { landedSinceLastRun: "x" }), false, "non-numeric count");
  assert.equal(due(dir, { landedSinceLastRun: -3 }), false, "negative count");
  assert.equal(due(dir, { landedSinceLastRun: NaN }), false, "NaN count");
  assert.equal(fs.existsSync(path.join(dir, "landsuite.json")), false, "zero landings writes no state");
}

// due(): a missing state dir and a broken landsuite.json both count as zero.
{
  const missing = stateDir("no-such-dir");
  assert.equal(due(missing, { landedSinceLastRun: EVERY }), true);
  assert.equal(readState(missing).sinceLast, 0);

  const broken = stateDir("broken");
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, "landsuite.json"), "not json {{{");
  assert.equal(due(broken, { landedSinceLastRun: 1 }), false);
  assert.equal(readState(broken).sinceLast, 1, "a broken file recovers into a real count");
  fs.writeFileSync(path.join(broken, "landsuite.json"), '{"sinceLast":"x"}');
  assert.equal(due(broken, { landedSinceLastRun: EVERY }), true, "garbage sinceLast reads as zero");
}

// culprit(): the suite fails only from landing index `bad` on.
const landings = (n) => Array.from({ length: n }, (_, i) => ({ jobId: `job-${i + 1}`, mergeCommit: `sha-${i + 1}` }));
const runnerFor = (badIndex) => async (upto) => {
  if (upto < 0 || upto < badIndex) return { ok: true, failing: null, tail: "ok" };
  return { ok: false, failing: ["tests/x.test.mjs"], tail: "boom" };
};

for (const n of [1, 2, 10, 13]) {
  for (const bad of [0, n - 1]) {
    const c = await culprit(landings(n), runnerFor(bad));
    assert.equal(c.jobId, `job-${bad + 1}`, `${n} landings, bad at ${bad}`);
    assert.equal(c.mergeCommit, `sha-${bad + 1}`);
    assert.deepEqual(c.failing, ["tests/x.test.mjs"]);
    assert.equal(c.tail, "boom");
  }
}

// culprit() nulls: empty input, green newest run, red base, throwing runner.
{
  assert.equal(await culprit([], runnerFor(0)), null, "no landings");
  assert.equal(await culprit(null, runnerFor(0)), null, "non-array");
  assert.equal(await culprit(landings(3), async () => ({ ok: true })), null, "green newest");
  assert.equal(await culprit(landings(3), async () => ({ ok: false, failing: "x", tail: "" })), null, "red base");
  assert.equal(await culprit(landings(3), async () => { throw new Error("runner died"); }), null, "throwing runner");
  assert.equal(await culprit(landings(3), "not a function"), null, "non-function runner");
  assert.equal(await culprit(landings(3), async () => null), null, "null result is not a failure");
  assert.equal(await culprit(landings(3), async () => "boom"), null, "string result is not a failure");
}

// culprit(): landings missing fields blame as nulls, and an inconclusive
// neighbour at the boundary makes it refuse to guess.
{
  const sparse = await culprit([{ jobId: "j" }, {}], runnerFor(1));
  assert.equal(sparse.jobId, null, "missing jobId reads as null");
  assert.equal(sparse.mergeCommit, null, "missing mergeCommit reads as null");
  assert.deepEqual(sparse.failing, ["tests/x.test.mjs"]);

  // Index 1 fails but index 0 is inconclusive (null): not a clean pass/fail
  // boundary, so there is nothing clean to blame.
  const odd = async (i) => (i === 1 || i === 2 ? { ok: false, failing: "x", tail: "" } : null);
  assert.equal(await culprit(landings(3), odd), null, "inconclusive neighbour refuses the blame");
}

// plan(): revert the merge, flag the job, log names the job and test, tail capped at 20 lines.
{
  const tail = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const p = plan({ jobId: 7, mergeCommit: "abc123", failing: "tests/y.test.mjs", tail });
  assert.equal(p.revert, "abc123");
  assert.equal(p.flag, 7);
  assert.ok(p.log.startsWith("suite failed after job 7: tests/y.test.mjs"));
  assert.ok(p.log.includes("line 30") && !p.log.includes("line 10"), "at most the last 20 tail lines");
  assert.equal(plan(null), null);
  assert.doesNotThrow(() => plan({}), "malformed input never throws");
  assert.equal(plan({ jobId: "?", failing: { name: "z" }, tail: null }).revert, null, "object failing + null tail");
  const pa = plan({ jobId: 3, mergeCommit: "def", failing: ["first.test", "second.test"], tail: "" });
  assert.ok(pa.log.includes("first.test"), "an array of failures names the first");
  assert.ok(!pa.log.includes("second.test"));
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-landsuite: tests passed");
