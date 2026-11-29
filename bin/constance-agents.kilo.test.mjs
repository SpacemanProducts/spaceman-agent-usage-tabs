// Focused tests for kilo's freeOnly handling in bin/constance-agents.mjs:
// judge() treats it as a last-resort fallback (available:true, fallback:true,
// worst:null, FALLBACK_NOTE) only while the snapshot is fresh and it can't
// read its limits — every other refusal still applies, and preferOrder ranks
// a fallback row after every other open agent no matter its scorecard.
// Same style as constance-agents.test.mjs: plain asserts, injected clocks.
import assert from "node:assert/strict";
import { judge, preferOrder, kiloPaidVerdict, FALLBACK_NOTE } from "./constance-agents.mjs";
import { costCheck } from "./kilo-free.mjs";

const now = Date.UTC(2026, 10, 25, 12);
const fresh = { now, generatedAt: now - 60e3 };
const stale = { now, generatedAt: now - 20 * 60e3 };
const ag = (id, extra = {}) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }], ...extra });
const kilo = (extra = {}) => ag("kilo", extra);

// ---- judge(): kilo is a fallback when it can't read its limits but is fresh.
{
  const v = judge(kilo({ cantRead: "Can't read" }), fresh);
  assert.equal(v.available, true, "cantRead kilo is still usable — it can't charge");
  assert.equal(v.fallback, true);
  assert.equal(v.worst, null, "no reading to rank by");
  assert.equal(v.reason, FALLBACK_NOTE);
  assert.equal(v.reason, "free models only; lowest-priority fallback");
}
// ---- An empty limits list is the same fallback, not "reports no limits".
{
  const v = judge(kilo({ limits: [] }), fresh);
  assert.equal(v.available, true);
  assert.equal(v.fallback, true);
  assert.equal(v.worst, null);
  assert.equal(v.reason, FALLBACK_NOTE);
}
// ---- A freeOnly agent has no meters to go stale: cantRead falls back even on a stale snapshot.
{
  const v = judge(kilo({ cantRead: "Can't read" }), stale);
  assert.equal(v.available, true);
  assert.equal(v.fallback, true);
  assert.equal(v.reason, FALLBACK_NOTE);
}
// ---- Ordinary refusals still win before the fallback is considered.
{
  assert.equal(judge(kilo({ signedIn: false }), fresh).reason, "sign-in needed");
  assert.equal(judge(kilo({ unsure: "old" }), fresh).reason, "reading is unsure", "unsure refuses even a freeOnly agent");
  assert.equal(judge(kilo({ cantRead: "x", unsure: "y" }), fresh).reason, FALLBACK_NOTE, "cantRead is checked first and a fresh freeOnly agent falls back");
  const boxed = judge(kilo({ cantRead: "x" }), { ...fresh, sandbox: () => "no bwrap for kilo" });
  assert.equal(boxed.available, false);
  assert.equal(boxed.reason, "can't run sandboxed: no bwrap for kilo", "a sandbox refusal beats the fallback");
  assert.equal(judge(kilo({ installed: false, cantRead: "x" }), fresh).reason, "not installed");
  assert.equal(judge(kilo({ limits: [] }), stale).reason, "usage reading is out of date", "an empty reading that's stale is refused, not a fallback");
}
// ---- Fallback is kilo/devin-only: grok with cantRead is still refused.
{
  const v = judge(ag("grok", { cantRead: "Can't read" }), fresh);
  assert.equal(v.available, false);
  assert.equal(v.reason, "can't read its limits");
  assert.equal(v.fallback, undefined, "a paid-capable agent never becomes a fallback");
  const devinStale = judge(ag("devin", { cantRead: "x" }), stale);
  assert.equal(devinStale.reason, FALLBACK_NOTE, "devin (freeOnly) falls back on a stale cantRead too");
  assert.equal(judge(ag("grok", { cantRead: "x" }), stale).reason, "can't read its limits", "a stale paid-capable agent is still refused");
}
// ---- preferOrder: a fallback row ranks after every other OPEN agent,
// even with a much better scorecard record and a perfect worst reading.
{
  const card = { agents: {
    kilo: { jobs: 9, accepted: 9, sentBack: 0, tokensSum: 9000, tokensN: 9, msSum: 0, msN: 0, recent: [] },
    grok: { jobs: 1, accepted: 0, sentBack: 1, tokensSum: 900000, tokensN: 1, msSum: 0, msN: 0, recent: [] },
    devin: { jobs: 1, accepted: 0, sentBack: 1, tokensSum: 900000, tokensN: 1, msSum: 0, msN: 0, recent: [] },
  }, seen: ["g1"] };
  const rows = [
    { id: "kilo", available: true, fallback: true, worst: null },
    { id: "grok", available: true, worst: 0.9 },
    { id: "devin", available: true, worst: 0.8 },
  ];
  const order = preferOrder(rows, card).map((r) => r.id);
  assert.deepEqual(order, ["devin", "grok", "kilo"], "the fallback is the last resort even with the best record");
  // A non-fallback kilo (readable limits) keeps its normal freeOnly advantage.
  const normal = preferOrder([{ id: "kilo", available: true, worst: 0.5 }, { id: "grok", available: true, worst: 0.5 }]);
  assert.deepEqual(normal.map((r) => r.id), ["kilo", "grok"], "kilo without fallback:true is not demoted");
  // An unavailable agent still ranks ahead of the fallback (fallback is only
  // last among usable rows — an agent that can't run at all sorts earlier).
  const mixed = preferOrder([{ id: "grok", available: false, reason: "hit its limit", worst: 1 }, { id: "kilo", available: true, fallback: true, worst: null }]);
  assert.deepEqual(mixed.map((r) => r.id), ["grok", "kilo"], "unavailable rows are not open, so fallback beats them on the fb key");
}
// ---- kiloPaidVerdict / costCheck: the launch pin doesn't soften the billing guard.
{
  assert.equal(kiloPaidVerdict('{"type":"step_finish","part":{"providerID":"kilo","modelID":"kilo-auto/free","cost":0}}\n'), null, "free model, zero cost stays clean");
  const paidModel = kiloPaidVerdict('{"providerID":"openai","modelID":"gpt-5"}\n');
  assert.equal(paidModel.fail, true, "a paid model in the stream fails the job");
  assert.match(paidModel.note, /non-free model openai\/gpt-5/);
  const costed = kiloPaidVerdict('{"cost":0.01}\n');
  assert.equal(costed.fail, true, "any reported cost > 0 fails the job");
  assert.match(costed.note, /cost 0\.01 reported/);
  // costCheck itself agrees on the same verdicts.
  assert.equal(costCheck('{"providerID":"kilo","modelID":"kilo-auto/free","cost":0}\n'), null);
  assert.equal(costCheck('{"providerID":"anthropic","modelID":"claude-sonnet-4"}\n').paid, true);
  assert.equal(costCheck('{"cost":{"input":0,"output":0.5}}\n').paid, true, "a nonzero cost field anywhere fails");
}
console.log("constance-agents.kilo: tests passed");
