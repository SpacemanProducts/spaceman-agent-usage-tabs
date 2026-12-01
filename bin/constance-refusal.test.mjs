// detectRefusal(): a failed run's log tail is checked for the walls agents
// actually report — paywall, quota, rate limit — and for the reset time they
// state. Only failed runs (non-zero exit, or no done file) are judged; a done
// file or exit 0 is never a refusal, however scary the words in the log.
import assert from "node:assert/strict";
import { detectRefusal } from "./constance-refusal.mjs";

const NOW = new Date(2026, 10, 30, 10, 0, 0).getTime(); // Mon Nov 30 2026, 10:00 local
const opts = { now: NOW };
const failed = { exitCode: 1, doneFile: false };

// ---- each listed pattern, on a plainly failed run ----
let r = detectRefusal("claude", "Error: Upgrade to Pro to continue", { ...failed, ...opts });
assert.equal(r?.kind, "refusal");
assert.match(r.reason, /plan upgrade/);
assert.equal(r.until, null);

r = detectRefusal("devin", "You have reached your limit. Upgrade your plan to keep going.", { ...failed, ...opts });
assert.equal(r?.kind, "refusal", "Devin's free-model paywall answer");

r = detectRefusal("grok", "API error (status 429 Too Many Requests): rate limit hit, try later", { ...failed, ...opts });
assert.equal(r?.kind, "rate-limit");
assert.match(r.reason, /rate limited/);

r = detectRefusal("copilot", "HTTP 429 from the endpoint", { ...failed, ...opts });
assert.equal(r?.kind, "rate-limit", "bare 429");

r = detectRefusal("agy", "Too many requests, slow down", { ...failed, ...opts });
assert.equal(r?.kind, "rate-limit");

r = detectRefusal("kilo", "subscription:free-usage-exhausted: You've used all the included free usage", { ...failed, ...opts });
assert.equal(r?.kind, "quota");

r = detectRefusal("claude", "quota exceeded for this billing period", { ...failed, ...opts });
assert.equal(r?.kind, "quota", "bare 'quota' word on a failed run");

r = detectRefusal("claude", "You've hit your 5-hour limit · resets 5:50pm", { ...failed, ...opts });
assert.equal(r?.kind, "quota", "'hit your ... limit'");
assert.equal(r.until, new Date(2026, 10, 30, 17, 50, 0).getTime(), "resets 5:50pm -> 17:50 today");

// Case-insensitivity.
r = detectRefusal("x", "UPGRADE TO PRO NOW", { ...failed, ...opts });
assert.equal(r?.kind, "refusal");

// ---- Kilo JSON error events (bin/kilo-free.mjs log shape) ----
const kiloErr = [
  JSON.stringify({ type: "step_start", part: { modelID: "free", providerID: "kilo-auto" } }),
  JSON.stringify({ type: "message.updated", message: { role: "assistant", content: [{ type: "text", text: "working" }] } }),
  JSON.stringify({ type: "error", error: { name: "APIError", data: { message: "429 Too Many Requests: quota exceeded", statusCode: 429 } } }),
].join("\n");
r = detectRefusal("kilo", kiloErr, { ...failed, ...opts });
assert.equal(r?.kind, "quota", "kilo JSON error event's message is read");

const kiloErr2 = JSON.stringify({ type: "message.updated", message: { role: "assistant", error: { name: "AuthError", data: { message: "Upgrade to Pro required" } } } });
r = detectRefusal("kilo", kiloErr2, { ...failed, ...opts });
assert.equal(r?.kind, "refusal", "error nested under message.error");

// ---- until parsing ----
r = detectRefusal("x", "rate limit hit; resets at 14:30", { ...failed, ...opts });
assert.equal(r?.kind, "rate-limit");
assert.equal(r.until, new Date(2026, 10, 30, 14, 30, 0).getTime(), "'resets at HH:MM' same day");

r = detectRefusal("x", "quota hit; resets at 09:15", { ...failed, ...opts });
assert.equal(r.until, new Date(2026, 11, 1, 9, 15, 0).getTime(), "a past reset time means tomorrow");

r = detectRefusal("x", "429 — try again in 5 minutes", { ...failed, ...opts });
assert.equal(r.until, NOW + 5 * 60e3, "'try again in N minutes'");

r = detectRefusal("x", "429 — try again in 90 seconds", { ...failed, ...opts });
assert.equal(r.until, NOW + 90e3, "'try again in N seconds'");

r = detectRefusal("x", "HTTP/1.1 429\nRetry-After: 120", { ...failed, ...opts });
assert.equal(r.until, NOW + 120e3, "Retry-After seconds");

r = detectRefusal("x", "rate limited, no stated time", { ...failed, ...opts });
assert.equal(r.until, null, "no stated time -> null");

// ---- negatives ----
assert.equal(detectRefusal("x", "Upgrade to Pro", { exitCode: 0, doneFile: false, ...opts }), null,
  "exit 0 is never a refusal");
assert.equal(detectRefusal("x", "Upgrade to Pro", { exitCode: 1, doneFile: true, ...opts }), null,
  "a done file means the agent finished its own way");
assert.equal(detectRefusal("x", "diff --git a/q b/q\n+  // respects the quota flag", { exitCode: 0, doneFile: false, ...opts }), null,
  "ordinary code text mentioning 'quota' at exit 0");
assert.equal(detectRefusal("x", "all tests pass\nBUILD SUCCESS", { exitCode: null, doneFile: true, ...opts }), null);
assert.equal(detectRefusal("x", "segmentation fault (core dumped)", { exitCode: 139, doneFile: false, ...opts }), null,
  "a plain crash is not a refusal");
assert.equal(detectRefusal("x", "", { ...failed, ...opts }), null);
assert.equal(detectRefusal("x", null, { ...failed, ...opts }), null);
assert.equal(detectRefusal("x", "rate limit", { exitCode: null, doneFile: false, ...opts })?.kind, "rate-limit",
  "no recorded exit code but no done file still counts as unfinished");

// ---- ordinary worker messages are never a refusal ----
for (const log of [
  "I fixed the quota parsing test; now running the full suite.",
  "All claims verified. The Weekly card shows when it resets at 7pm and handles the rate limit state.",
  "Edited bin/collect.mjs line 429. Running tests.",
  "The new probe test passes.\nAdded handling for 'usage limit' messages.\nRunning the suite now.",
  "Rate limit handling is done.\nQuota tests are next.",
  "Error: assertion failed at bin/collect.mjs:429",
  "Error: expected quota 5, got 4",
  "Error: Upgrade to Pro\nretrying\nit worked\nmore work\nmore work\nmore work\nRunning tests.",
]) assert.equal(detectRefusal("devin", log, { exitCode: null, doneFile: false, ...opts }), null, log);

// A reset time in earlier chatter is not the wall's reset time.
assert.equal(detectRefusal("x", "the card resets at 7pm\na\nb\nc\nd\ne\nError: rate limit exceeded", { ...failed, ...opts }).until, null);

console.log("constance-refusal ok");
