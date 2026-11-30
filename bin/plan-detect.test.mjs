// Tests for plan-detect.mjs: detectPlan turns an agent's raw login/config
// signals into an exact plan id from the real model-catalog.json; ambiguity
// stays unknown with candidates for the owner to pick; applyPick only lets a
// saved pick win while it is still a candidate (or nothing was detected);
// needsRecheck re-checks daily; parseJwtPayload decodes a JWT payload without
// ever exposing the token. Plain node:assert, no network. Run:
//   HOME=$(mktemp -d -p /var/tmp) node bin/plan-detect.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectPlan, applyPick, needsRecheck, parseJwtPayload } from "./plan-detect.mjs";

// Scratch home under /var/tmp (never the real home); plan-detect is pure so
// nothing should touch it, but the job brief requires tests to run isolated.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "plan-detect-")); break; } catch {}
}
assert.ok(root, "scratch home");
process.env.HOME = root;

const catalog = JSON.parse(fs.readFileSync(
  fileURLToPath(new URL("../model-catalog.json", import.meta.url)), "utf8"));

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const jwt = (payload) => `${b64url({ alg: "none" })}.${b64url(payload)}.sig`;

// --- antigravity: Ultra is real but 5x vs 20x is unknowable ------------------
{
  const r = detectPlan("antigravity", { paidTier: { id: "g1-ultra-tier", name: "Google AI Ultra" } }, catalog);
  assert.equal(r.plan, null);
  assert.equal(r.known, false);
  assert.deepEqual(r.candidates, ["google-ai-ultra-5x", "google-ai-ultra-20x"]);
  assert.equal(r.why, "Google reports Ultra but not whether it is 5x or 20x; pick yours.");
}

// --- antigravity: Free tier with quota pools -> known, windows from buckets --
{
  const r = detectPlan("antigravity", {
    tier: "free",
    pools: [{ buckets: [{ window: "3p-weekly" }, { window: "3p-5h" }] }],
  }, catalog);
  assert.equal(r.plan, "free");
  assert.equal(r.known, true);
  assert.ok(r.windows.includes("weekly"), `windows has weekly: ${JSON.stringify(r.windows)}`);
  assert.ok(r.windows.includes("5h"), `windows has 5h: ${JSON.stringify(r.windows)}`);
}

// --- codex: plan comes from the id_token JWT claim; token never leaks -------
{
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } });
  const r = detectPlan("codex", { idToken: token }, catalog);
  assert.equal(r.plan, null);
  assert.equal(r.known, false);
  assert.deepEqual(r.candidates, ["pro-100", "pro-200", "pro-500"]);
  assert.ok(/\$100/.test(r.why) && /\$200/.test(r.why) && /\$500/.test(r.why), `why names the prices: ${r.why}`);
  assert.ok(!JSON.stringify(r).includes(token), "the token string must never appear in the result");
}

// --- claude: subscriptionType max -> the Max plan, known ---------------------
{
  const r = detectPlan("claude", { subscriptionType: "max" }, catalog);
  assert.equal(r.plan, "max");
  assert.equal(r.known, true);
  assert.equal(r.name, "Max");
}

// --- grok: settings.subscription_tier_display 'Ultra' -> ultra ----------------
{
  const r = detectPlan("grok", { settings: { subscription_tier_display: "Ultra" } }, catalog);
  assert.equal(r.plan, "ultra");
  assert.equal(r.known, true);
}

// --- copilot: a free sku matches no plan (catalog only has Max) --------------
{
  const r = detectPlan("copilot", { accessTypeSku: "free_limited_copilot" }, catalog);
  assert.equal(r.plan, null);
  assert.equal(r.known, false);
  assert.ok(/matches no plan/.test(r.why), `why: ${r.why}`);
}

// --- no signals at all -> honest unknown -------------------------------------
{
  const r = detectPlan("claude", {}, catalog);
  assert.equal(r.plan, null);
  assert.equal(r.known, false);
  assert.equal(r.why, "unknown: claude reported no plan");
}

// --- agent missing from the catalog -> honest why, plan null ------------------
{
  const r = detectPlan("nosuchagent", { plan: "pro" }, catalog);
  assert.equal(r.plan, null);
  assert.equal(r.known, false);
  assert.ok(r.why.length > 0 && !/undefined|null/.test(r.why), `why is honest: ${r.why}`);
}

// --- applyPick: a saved pick only wins while it is still a candidate ---------
{
  const ambiguous = detectPlan("antigravity",
    { paidTier: { id: "g1-ultra-tier", name: "Google AI Ultra" } }, catalog);

  const win20x = applyPick(ambiguous, { antigravity: { plan: "google-ai-ultra-20x", at: Date.now() } });
  assert.equal(win20x.plan, "google-ai-ultra-20x");
  assert.equal(win20x.pickedByYou, true);
  assert.ok(win20x.why.endsWith("picked by you."), `why: ${win20x.why}`);

  const loseFree = applyPick(ambiguous, { antigravity: { plan: "free", at: Date.now() } });
  assert.equal(loseFree.plan, null);
  assert.equal(loseFree.pickedByYou, false);

  const nothing = detectPlan("antigravity", {}, catalog);
  const pickOnly = applyPick(nothing, { antigravity: { plan: "free" } });
  assert.equal(pickOnly.plan, "free");
  assert.equal(pickOnly.pickedByYou, true);

  const certain = detectPlan("claude", { subscriptionType: "max" }, catalog);
  const disagree = applyPick(certain, { claude: { plan: "pro" } });
  assert.equal(disagree.plan, "max");
  assert.equal(disagree.pickedByYou, false);

  const strPick = applyPick(ambiguous, { antigravity: "google-ai-ultra-5x" });
  assert.equal(strPick.plan, "google-ai-ultra-5x");
  assert.equal(strPick.pickedByYou, true);
}

// --- needsRecheck: daily ------------------------------------------------------
{
  const now = Date.now();
  const H = 60 * 60 * 1000;
  assert.equal(needsRecheck(0, now), true);
  assert.equal(needsRecheck(NaN, now), true);
  assert.equal(needsRecheck(undefined, now), true);
  assert.equal(needsRecheck(now - (23 * H + 59 * 60 * 1000), now), false);
  assert.equal(needsRecheck(now - (24 * H + 1), now), true);
}

// --- parseJwtPayload: garbage in, null out, never throws ----------------------
{
  for (const bad of ["garbage", "", null, undefined, "a.b", jwt([]), "a.b.c", 42])
    assert.equal(parseJwtPayload(bad), null, `parseJwtPayload(${JSON.stringify(bad)})`);
  const claims = parseJwtPayload(jwt({ sub: "u1", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } }));
  assert.equal(claims["https://api.openai.com/auth"].chatgpt_plan_type, "pro");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("plan-detect: tests passed");
