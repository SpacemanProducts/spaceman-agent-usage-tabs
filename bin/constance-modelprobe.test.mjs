// Tests for bin/constance-modelprobe.mjs. The runner is always a fake — no
// real CLI, HOME, keyring or network is touched.
import assert from "node:assert/strict";
import { probeModel, lastWorkingModel, chooseModel, PROBE_PROMPT, CACHE_MS } from "./constance-modelprobe.mjs";

const ok = () => ({ code: 0, stdout: "OK\n", stderr: "" });
const fail = (stdout = "", stderr = "", code = 1) => ({ code, stdout, stderr });

// ---- probeModel
{
  const r = await probeModel({ agent: "grok", model: "grok-4", run: () => ok() });
  assert.deepEqual(r, { ok: true, reason: "", ms: r.ms });
  assert.ok(r.ms >= 0);
}
{
  let seen;
  await probeModel({ agent: "grok", model: "m", run: (a, m, p) => { seen = { a, m, p }; return ok(); } });
  assert.equal(seen.p, PROBE_PROMPT);
  assert.equal(seen.a, "grok");
  assert.equal(seen.m, "m");
}
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("hello there", "", 0) })).ok, false, "exit 0 without OK fails");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("", "rate limit hit", 1) })).reason, "rate limit");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("", "Please Upgrade to Pro", 1) })).reason, "Upgrade to Pro");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("quota exceeded", "", 1) })).reason, "quota");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("", "subscription:free-usage-exhausted", 429) })).reason, "free-usage-exhausted");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => fail("nope", "", 3) })).reason, "exit 3");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => ({ code: 0, stdout: "sure, OK then", stderr: "" }) })).ok, true, "OK as a word counts");
assert.equal((await probeModel({ agent: "a", model: "m", run: () => ({ code: 0, stdout: "OOK", stderr: "" }) })).ok, false, "OOK is not OK");
assert.equal((await probeModel({ agent: "a", model: "", run: () => ok() })).reason, "no model");
assert.equal((await probeModel({ agent: "a", model: "m" })).reason, "no runner");
{
  const r = await probeModel({ agent: "a", model: "m", run: () => { throw new Error("boom"); } });
  assert.equal(r.ok, false); assert.match(r.reason, /boom/);
}
{
  // Async runner and timeout.
  const slow = probeModel({ agent: "a", model: "m", timeoutMs: 20, run: () => new Promise((res) => setTimeout(() => res(ok()), 200)) });
  const r = await slow;
  assert.equal(r.ok, false); assert.equal(r.reason, "timed out");
  const fast = await probeModel({ agent: "a", model: "m", timeoutMs: 1000, run: async () => ok() });
  assert.equal(fast.ok, true);
}

// Cache: per agent+model, 6 h, in a passed-in Map.
{
  const cache = new Map();
  let calls = 0;
  const run = () => { calls++; return fail("", "quota", 1); };
  const a = await probeModel({ agent: "grok", model: "m1", run, cache });
  const b = await probeModel({ agent: "grok", model: "m1", run, cache });
  const c = await probeModel({ agent: "grok", model: "m2", run, cache });
  assert.equal(calls, 2, "second m1 probe is cached, m2 is not");
  assert.equal(a.reason, "quota"); assert.deepEqual(b, a);
  // Expired entries re-probe.
  let now = 1000;
  const cache2 = new Map();
  const run2 = () => ({ code: 0, stdout: "OK", stderr: "" });
  await probeModel({ agent: "a", model: "m", run: run2, cache: cache2, now: () => now });
  now += CACHE_MS + 1;
  let n = 0;
  await probeModel({ agent: "a", model: "m", run: () => { n++; return run2(); }, cache: cache2, now: () => now });
  assert.equal(n, 1, "a stale entry is not reused");
}

// ---- lastWorkingModel
{
  const log = [
    { agent: "grok", model: "old-model", status: "finished", finishedAt: 10 },
    { agent: "grok", model: "new-model", status: "accepted", finishedAt: 20 },
    { agent: "grok", model: "running-model", status: "running", finishedAt: 30 },
    { agent: "codex", model: "other-agent", status: "finished", finishedAt: 40 },
    { agent: "grok", model: "unknown", status: "finished", finishedAt: 50 },
    { agent: "grok", model: "sent-back", status: "sent back", finishedAt: 60 },
    { agent: "agy", model: "fallback", status: "finished", startedAt: 5 },
  ];
  assert.equal(lastWorkingModel(log, "grok"), "new-model");
  assert.equal(lastWorkingModel(log, "agy"), "fallback", "startedAt orders when finishedAt is missing");
  assert.equal(lastWorkingModel(log, "devin"), null);
  assert.equal(lastWorkingModel([], "grok"), null);
  assert.equal(lastWorkingModel(null, "grok"), null);
  // finishedAt beats startedAt; a later entry wins a tie.
  const tie = [
    { agent: "a", model: "first", status: "finished", finishedAt: 5 },
    { agent: "a", model: "second", status: "finished", finishedAt: 5 },
  ];
  assert.equal(lastWorkingModel(tie, "a"), "second");
}

// ---- chooseModel
{
  // wanted === current: no probe at all.
  let probed = 0;
  const probe = () => { probed++; return { ok: true }; };
  const r = await chooseModel({ agent: "grok", wanted: "m", current: "m", probe });
  assert.deepEqual(r, { model: "m", switched: false, note: "" });
  assert.equal(probed, 0);
}
{
  const probe = async ({ model }) => ({ ok: model === "good", reason: model === "good" ? "" : "quota", ms: 1 });
  const r = await chooseModel({ agent: "grok", wanted: "good", current: "old", probe });
  assert.deepEqual(r, { model: "good", switched: true, note: "switched to good" });
}
{
  const probe = async () => ({ ok: false, reason: "rate limit", ms: 5 });
  const r = await chooseModel({ agent: "grok", wanted: "bad", current: "old", probe });
  assert.equal(r.model, "old");
  assert.equal(r.switched, false);
  assert.equal(r.note, "stayed on old: bad failed a test (rate limit)");
}
{
  // current unknown -> lastWorking model keeps the job on something proven.
  const probe = async () => ({ ok: false, reason: "timed out", ms: 9 });
  const r = await chooseModel({ agent: "grok", wanted: "bad", current: null, lastWorking: "last-good", probe });
  assert.equal(r.model, "last-good");
  assert.equal(r.switched, true);
  assert.equal(r.note, "stayed on last-good: bad failed a test (timed out)");
}
{
  // Nothing known-good: no model, honest note.
  const probe = async () => ({ ok: false, reason: "exit 1", ms: 1 });
  const r = await chooseModel({ agent: "grok", wanted: "bad", current: null, probe });
  assert.equal(r.model, null);
  assert.match(r.note, /bad failed a test \(exit 1\)/);
}
{
  // Cache: a failing wanted probes once per agent+model within 6 h.
  const cache = new Map();
  let calls = 0;
  const probe = async () => { calls++; return { ok: false, reason: "quota", ms: 1 }; };
  await chooseModel({ agent: "grok", wanted: "bad", current: "old", probe, cache });
  await chooseModel({ agent: "grok", wanted: "bad", current: "old", probe, cache });
  await chooseModel({ agent: "codex", wanted: "bad", current: "old", probe, cache });
  assert.equal(calls, 2, "cached per agent+model");
}
{
  // A throwing probe is a failed test, not a crash.
  const r = await chooseModel({ agent: "grok", wanted: "bad", current: "old", probe: () => { throw new Error("cli missing"); } });
  assert.equal(r.model, "old");
  assert.match(r.note, /cli missing/);
}

console.log("constance-modelprobe: ok");
