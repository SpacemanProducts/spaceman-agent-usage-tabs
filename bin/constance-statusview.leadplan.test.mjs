// constance-statusview.mjs leadPlanIsLarge: plan detection through the real
// model catalog — a known detection's plan id decides, unknown detections
// count only when every candidate id resolves and is large, and a plain plan
// name string is never guessed at. Runs against a mktemp fake HOME; the real
// home is untouched and no agent CLI is ever run.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.tiles.test.mjs: /var/tmp
// first, then /run, then ~/.cache, then os.tmpdir().
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-leadplan-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-leadplan-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const V = await import("./constance-statusview.mjs");
const { loadCatalog, plansFor } = await import("./model-catalog.mjs");
const { isLargePlan } = await import("./constance-tiles.mjs");

const catalog = loadCatalog();
assert.ok(!catalog.error, `real model catalog loads: ${catalog.error}`);

// Real plan ids straight from the catalog: a large Antigravity Ultra id, the
// other large Ultra id, the small Free id, and Claude's small Pro.
const agyPlans = plansFor("antigravity", catalog);
const largeAgy = agyPlans.map((p) => p?.id).filter((id) => {
  const p = agyPlans.find((x) => x?.id === id);
  return id && isLargePlan(p) && /ultra/i.test(String(p.name || id));
});
assert.ok(largeAgy.length >= 2, "catalog has at least two large antigravity ultra plans");
const smallAgy = agyPlans.find((p) => p?.id && !isLargePlan(p));
assert.ok(smallAgy, "catalog has a small antigravity plan");
const claudePro = plansFor("claude", catalog).find((p) => p?.id === "pro");
assert.ok(claudePro && !isLargePlan(claudePro), "catalog claude pro is small");
const [agyLargeId, agyLargeId2] = largeAgy;
const rec = (planDetect, plan) => ({ id: "antigravity", planDetect, plan });

// (1) A known detection naming a large plan -> large.
assert.equal(V.leadPlanIsLarge(rec({ known: true, plan: agyLargeId }), catalog, "antigravity"), true);
// (2) A known detection naming Claude's small Pro -> not large.
assert.equal(V.leadPlanIsLarge({ id: "claude", planDetect: { known: true, plan: "pro" }, plan: "Pro" }, catalog, "claude"), false);
// (3) Unknown detection whose candidates are all large ultra ids -> large.
assert.equal(V.leadPlanIsLarge(rec({ known: false, candidates: [agyLargeId, agyLargeId2] }), catalog, "antigravity"), true);
// (4) Candidates mixing a large and a small id -> not large.
assert.equal(V.leadPlanIsLarge(rec({ known: false, candidates: [agyLargeId, smallAgy.id] }), catalog, "antigravity"), false);
// (5) A candidate id missing from the catalog -> not large.
assert.equal(V.leadPlanIsLarge(rec({ known: false, candidates: [agyLargeId, "not-a-real-plan"] }), catalog, "antigravity"), false);
// (6) A plan name string with no planDetect -> never guessed.
assert.equal(V.leadPlanIsLarge(rec(null, "Google AI Ultra"), catalog, "antigravity"), false);
// (7) A plan that is already an object answers exactly like isLargePlan.
const planObj = { priceUsdMonth: 250 };
assert.equal(V.leadPlanIsLarge(rec(null, planObj), catalog, "antigravity"), isLargePlan(planObj));
// (8) Degenerate inputs never throw.
assert.equal(V.leadPlanIsLarge(null, catalog, "claude"), false);
assert.equal(V.leadPlanIsLarge({ plan: "x" }, null, "claude"), false);
assert.equal(V.leadPlanIsLarge(rec("garbage", "x"), catalog, "antigravity"), false);
assert.equal(V.leadPlanIsLarge(rec({ known: "yes", candidates: "nope" }, "x"), catalog, "antigravity"), false);

console.log("constance-statusview.leadplan.test.mjs: ok");
