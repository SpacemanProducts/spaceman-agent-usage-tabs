// Item 6: planObjOf turns a string plan + planDetect into a catalog plan object;
// brainWorkerReason uses it to decide if the brain's agent can also be a worker.
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-planobj-"));
process.env.HOME = home; process.env.XDG_STATE_HOME = path.join(home, "state");
const { planObjOf, brainWorkerReason } = await import("./constance-ctx.mjs");
const { planIsLarge } = await import("./constance-planroute.mjs");

const catalog = { agents: { antigravity: { plans: [
  { id: "free", name: "Free", priceUsdMonth: 0 },
  { id: "google-ai-ultra-20x", name: "Google AI Ultra 20x", priceUsdMonth: 200 },
] } } };

// An object plan always wins, even over planDetect.
const objPlan = { id: "pro", name: "Pro", priceUsdMonth: 20 };
assert.deepEqual(planObjOf({ id: "antigravity", plan: objPlan, planDetect: { plan: "google-ai-ultra-20x" } }, catalog), objPlan);

// String plan + planDetect builds from the injected catalog -> large plan.
const detected = planObjOf({ id: "antigravity", plan: "Google AI Ultra 20x", planDetect: { plan: "google-ai-ultra-20x" } }, catalog);
assert.deepEqual(detected, { id: "google-ai-ultra-20x", name: "Google AI Ultra 20x", priceUsdMonth: 200 });
assert.equal(planIsLarge(detected), true);

// brainWorkerReason on that agent: under 60% -> null (can share), 70% -> reserve reason.
const brain = { id: "antigravity", plan: "Google AI Ultra 20x", planDetect: { plan: "google-ai-ultra-20x" }, limits: [{ title: "Weekly", percent: 0.5 }] };
assert.equal(brainWorkerReason(brain), null);
assert.equal(brainWorkerReason({ ...brain, limits: [{ title: "Weekly", percent: 0.7 }] }),
  "it is her brain right now (keeping room for the lead: Weekly at 70%)");

// String plan with no planDetect -> plan unknown, never guessed.
assert.equal(planObjOf({ id: "antigravity", plan: "Google AI Ultra 20x" }, catalog), null);
assert.equal(brainWorkerReason({ id: "antigravity", plan: "Google AI Ultra 20x", limits: [] }),
  "it is her brain right now (plan unknown)");

// Unknown planId -> priceUsdMonth 0, not large.
const unknown = planObjOf({ id: "antigravity", plan: "mystery", planDetect: { plan: "no-such-plan" } }, catalog);
assert.deepEqual(unknown, { id: "no-such-plan", name: "no-such-plan", priceUsdMonth: 0 });
assert.equal(planIsLarge(unknown), false);
assert.equal(brainWorkerReason({ id: "antigravity", plan: "mystery", planDetect: { plan: "no-such-plan" }, limits: [] }),
  "it is her brain right now (its plan is not large enough to share)");

fs.rmSync(home, { recursive: true, force: true });
console.log("constance-ctx.planobj: ok");
