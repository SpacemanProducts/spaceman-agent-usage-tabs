// Item 6: the brain's agent doubles as a worker only on a large detected plan with a reserve kept.
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-brainworker-"));
process.env.HOME = home; process.env.XDG_STATE_HOME = path.join(home, "state");
const { brainWorkerReason } = await import("./constance-ctx.mjs");
assert.equal(brainWorkerReason(undefined), "it is her brain right now (plan unknown)");
assert.equal(brainWorkerReason({ plan: "ultra" }), "it is her brain right now (plan unknown)");
assert.equal(brainWorkerReason({ plan: { id: "pro", priceUsdMonth: 20 } }), "it is her brain right now (its plan is not large enough to share)");
assert.equal(brainWorkerReason({ plan: { id: "ultra-20x", priceUsdMonth: 200 }, limits: [{ title: "Weekly", percent: 0.6 }] }),
  "it is her brain right now (keeping room for the lead: Weekly at 60%)");
assert.equal(brainWorkerReason({ plan: { id: "ultra-20x", priceUsdMonth: 200 }, limits: [{ title: "Weekly", percent: null }, { title: "5h", percent: 0.1 }] }), null);
assert.equal(brainWorkerReason({ plan: { id: "max", priceUsdMonth: 100 } }), null);
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-ctx.brainworker: ok");
