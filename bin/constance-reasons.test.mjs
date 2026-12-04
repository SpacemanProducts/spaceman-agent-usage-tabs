// bin/constance-reasons.mjs: the reason table and reasonFor().
import assert from "node:assert/strict";
import { REASONS, reasonFor } from "./constance-reasons.mjs";

const KEYS = [
  "signin-expired", "signin-needed", "keyring-locked", "keyring-optin",
  "limit-hit", "limit-pct", "network", "stale-reading", "cant-read",
  "not-installed", "no-launch", "setting-off", "paused", "held-room",
  "sandbox-missing",
];
const TRANSIENT = new Set(["held-room", "stale-reading"]);

assert.deepEqual(Object.keys(REASONS).sort(), [...KEYS].sort(), "the table has exactly the required keys");
for (const k of KEYS) {
  const e = REASONS[k];
  assert.ok(e && typeof e === "object", `${k} exists`);
  assert.equal(typeof e.reason, "string");
  assert.ok(e.reason.trim() !== "", `${k} has a non-empty reason`);
  if (e.next === null) {
    assert.ok(TRANSIENT.has(k), `${k}: next may be null only for transient states`);
    assert.match(e.reason, /itself|by itself|next refresh/i, `${k}: a null next must say in reason that it clears itself`);
  } else {
    assert.equal(typeof e.next, "string");
    assert.ok(e.next.trim() !== "", `${k} has a non-empty next`);
  }
}

// reasonFor fills the placeholders and returns the key.
{
  const r = reasonFor("limit-pct", { pct: 90, agent: "Grok", setting: "x" });
  assert.deepEqual(Object.keys(r).sort(), ["key", "next", "reason"]);
  assert.equal(r.key, "limit-pct");
  assert.equal(r.reason, "it's at 90% of a limit");
  assert.ok(!r.reason.includes("{"), "no placeholder left");
}
{
  const r = reasonFor("keyring-optin", { setting: "Copilot may use the desktop keyring" });
  assert.equal(r.next, 'turn on "Copilot may use the desktop keyring" in Settings');
}
{
  const r = reasonFor("signin-needed", { agent: "Grok" });
  assert.equal(r.reason, "it isn't signed in");
  assert.equal(r.next, "sign in to Grok once, then Constance can use it");
}
{
  const r = reasonFor("network", { pct: 1, agent: "A", setting: "S" });
  assert.equal(r.reason, "can't reach its usage server (network down?)");
  assert.equal(r.next, "check your connection; it retries by itself");
}
// Missing vars leave the placeholder text rather than guessing.
assert.equal(reasonFor("limit-pct").reason, "it's at {pct}% of a limit");
// null next stays null.
assert.equal(reasonFor("stale-reading").next, null);
assert.equal(reasonFor("held-room").next, null);
// Unknown keys return null.
assert.equal(reasonFor("bogus"), null);
assert.equal(reasonFor(""), null);
assert.equal(reasonFor(undefined), null);
assert.equal(reasonFor("__proto__"), null, "an inherited name is not a key");
assert.equal(reasonFor("constructor"), null);

console.log("constance-reasons.test.mjs: ok");
