// judge() tags every skip with a reasonKey/next from bin/constance-reasons.mjs
// while keeping the plain `reason` string unchanged. Pure judge() calls with
// seeded records — the sandbox callback is injected, no IO, no scratch dirs.
import assert from "node:assert/strict";
import { judge } from "./constance-agents.mjs";
import { sandboxProblem } from "./constance-sandbox.mjs";

const now = Date.UTC(2026, 10, 23, 12);
const at = { now, generatedAt: now - 60e3 };
const ag = (id, extra = {}) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }], ...extra });
const key = (v) => v.reasonKey;

// ---- Sign-in: expired vs never signed in (same reason string, different key).
{
  const never = judge(ag("grok", { signedIn: false }), at);
  assert.equal(never.reason, "sign-in needed");
  assert.equal(key(never), "signin-needed");
  assert.equal(never.next, "sign in to grok once, then Constance can use it");

  const lapsed = judge(ag("grok", { signedIn: false, status: "Sign-in expired and Grok couldn't refresh it — run `grok login`." }), at);
  assert.equal(lapsed.reason, "sign-in needed", "the reason string is unchanged");
  assert.equal(key(lapsed), "signin-expired");
  assert.equal(lapsed.next, "sign in to grok again with its own login command");

  const flagged = judge(ag("claude", { signedIn: false, loginExpired: true, status: "Not signed in — run `claude` to log in." }), { ...at, claudeWorker: true });
  assert.equal(key(flagged), "signin-expired", "the loginExpired flag alone marks it expired");
}

// ---- Keyring: locked (opted in, lookup found no secret) vs opt-in missing.
{
  const locked = judge(ag("copilot"), {
    ...at,
    sandbox: (x) => sandboxProblem(x, []),
    keyringAgents: [],
    keyringLogin: { copilot: true },
    keyringLoginOk: { copilot: false },
  });
  assert.equal(locked.available, false);
  assert.equal(key(locked), "keyring-locked");
  assert.equal(locked.next, "unlock your desktop keyring (log in to the desktop session)");

  const optin = judge(ag("copilot"), {
    ...at,
    sandbox: (x) => sandboxProblem(x, []),
    keyringAgents: [],
    keyringLogin: {},
  });
  assert.equal(optin.needsSetting?.setting, "constanceKeyringAgents", "the opt-in flag still reaches the panel");
  assert.equal(key(optin), "keyring-optin");
  assert.equal(optin.next, 'turn on "Copilot may use the desktop keyring" in Settings');

  const boxed = judge(ag("grok"), { ...at, sandbox: () => "no bwrap for grok" });
  assert.equal(key(boxed), "sandbox-missing", "a non-keyring sandbox refusal is not the keyring keys");
  assert.equal(boxed.reason, "can't run sandboxed: no bwrap for grok");
}

// ---- Network: a reading that failed on the network, in cantRead or status.
{
  for (const rec of [
    { cantRead: "Limits unavailable (network)." },
    { cantRead: "Can't read", status: "fetch failed: getaddrinfo ENOTFOUND api.example.com" },
    { cantRead: "Can't read", status: "request timed out" },
    { cantRead: "Can't read", status: "usage unavailable right now (ECONNREFUSED)" },
  ]) {
    const v = judge(ag("grok", rec), at);
    assert.equal(v.reason, "can't read its limits", "reason string unchanged");
    assert.equal(key(v), "network", JSON.stringify(rec));
    assert.equal(v.next, "check your connection; it retries by itself");
  }
  // Ordinary text that merely contains 'network' must NOT become the network key.
  for (const rec of [
    { cantRead: "Can't read", status: "network: ok" },
    { cantRead: "Can't read", status: "model network-pro is fine" },
    { cantRead: "Can't read", status: "the network is fine" },
    { cantRead: "Can't read local stats only" },
  ]) {
    const v = judge(ag("grok", rec), at);
    assert.equal(key(v), "cant-read", JSON.stringify(rec));
  }
}

// ---- Limits: pct filled for limit-pct, limit-hit for a wall.
{
  const pct = judge(ag("copilot", { limits: [{ percent: 0.9 }] }), at);
  assert.equal(pct.reason, "at 90% of a limit");
  assert.equal(key(pct), "limit-pct");
  assert.equal(typeof pct.next, "string");
  assert.ok(pct.next.length > 0);

  const hit = judge(ag("cursor", { limits: [{ percent: 1, hitAt: "x" }] }), at);
  assert.equal(hit.reason, "hit its limit");
  assert.equal(key(hit), "limit-hit");
}

// ---- The rest of the skip table.
{
  assert.equal(key(judge(ag("claude"), at)), "setting-off", "Claude-as-worker is a Settings switch");
  assert.ok(judge(ag("claude"), at).next.includes("Claude may work as a worker"));

  assert.equal(key(judge(ag("grok", { installed: false }), at)), "not-installed");
  assert.equal(key(judge(ag("freebuff", { installed: true, signedIn: true, limits: [] }), at)), "no-launch");
  assert.equal(key(judge(ag("nosuchagent"), at)), "no-launch");
  assert.equal(key(judge(ag("grok"), { ...at, pauses: { grok: { until: now + 60e3, reason: "at its wall" } } })), "paused");

  const stale = judge(ag("grok"), { now, generatedAt: now - 20 * 60e3 });
  assert.equal(stale.reason, "usage reading is out of date");
  assert.equal(key(stale), "stale-reading");
  assert.equal(stale.next, null, "stale readings clear themselves");

  const unsure = judge(ag("grok", { unsure: "old" }), at);
  assert.equal(key(unsure), "stale-reading");

  const cant = judge(ag("grok", { cantRead: "Can't read" }), at);
  assert.equal(key(cant), "cant-read");
  assert.equal(cant.next, "check that grok is signed in and its CLI still works");

  const nolimits = judge(ag("grok", { limits: [] }), at);
  assert.equal(nolimits.reason, "reports no limits");
  assert.equal(key(nolimits), "cant-read");
}

// ---- Available rows carry no key.
{
  const ok = judge(ag("grok"), at);
  assert.equal(ok.available, true);
  assert.ok(ok.reasonKey == null, "an available agent has no reasonKey");
  assert.ok(ok.next == null, "an available agent has no next");
}

console.log("constance-agents.reasons.test.mjs: ok");
