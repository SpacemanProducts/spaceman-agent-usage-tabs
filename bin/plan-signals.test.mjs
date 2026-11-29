import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { readSignals, detectAll } from "./plan-signals.mjs";

// Everything is in-memory: readFile is a lookup over a plain object keyed by
// the exact paths the readers build, and the env overrides point at fake
// paths under a fake home. No real file is ever touched.
const fakeHome = path.join(os.tmpdir(), "plan-signals-fake-home");
process.env.CLAUDE_CONFIG_DIR = path.join(fakeHome, ".claude");
process.env.CODEX_HOME = path.join(fakeHome, ".codex");
process.env.GROK_HOME = path.join(fakeHome, ".grok");

const claudeFile = path.join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json");
const codexFile = path.join(process.env.CODEX_HOME, "auth.json");
const grokFile = path.join(process.env.GROK_HOME, "settings_cache.json");

const makeRead = (files) => (p) => {
  if (Object.prototype.hasOwnProperty.call(files, p)) return files[p];
  const e = new Error(`ENOENT: no such file, open '${p}'`); e.code = "ENOENT"; throw e;
};
const boom = () => { throw new Error("disk on fire"); };
const noFiles = makeRead({});

// --- claude: credentials carry subscriptionType + rateLimitTier ----------
let r = readSignals("claude", {
  home: fakeHome,
  readFile: makeRead({ [claudeFile]: JSON.stringify({ claudeAiOauth: { subscriptionType: "max", rateLimitTier: "default_claude_max" } }) }),
});
assert.equal(r.signals.subscriptionType, "max");
assert.equal(r.signals.rateLimitTier, "default_claude_max");
assert.equal(r.missing, null);
assert.ok(r.source.includes("subscriptionType"));

// fields absent -> signals still shaped, missing says why
r = readSignals("claude", { home: fakeHome, readFile: makeRead({ [claudeFile]: JSON.stringify({ claudeAiOauth: {} }) }) });
assert.deepEqual(r.signals, {});
assert.ok(r.missing);

// --- codex: tokens.id_token passes through untouched ----------------------
const TOKEN = "fake.jwt.token-value";
r = readSignals("codex", { home: fakeHome, readFile: makeRead({ [codexFile]: JSON.stringify({ tokens: { id_token: TOKEN } }) }) });
assert.equal(r.signals.idToken, TOKEN);
assert.equal(r.missing, null);

// the token may appear ONLY as signals.idToken — nowhere else in the result
{
  const clone = JSON.parse(JSON.stringify(r));
  delete clone.signals.idToken;
  assert.ok(!JSON.stringify(clone).includes(TOKEN), "token leaked outside signals.idToken");
}

// --- grok: settings_cache.json payload is a JSON string -> object ---------
const grokPayload = { settings: { subscription_tier_display: "SuperGrok" } };
r = readSignals("grok", { home: fakeHome, readFile: makeRead({ [grokFile]: JSON.stringify({ payload: JSON.stringify(grokPayload) }) }) });
assert.equal(typeof r.signals.payload, "object");
assert.deepEqual(r.signals.payload, grokPayload);
assert.equal(r.missing, null);

// --- antigravity: plan/limits come only from the data record ---------------
r = readSignals("antigravity", { home: fakeHome, readFile: noFiles, data: { plan: "Free", limits: [{ title: "Weekly" }] } });
assert.equal(r.signals.plan, "Free");
assert.deepEqual(r.signals.limits, [{ title: "Weekly" }]);
assert.equal(r.missing, null);
r = readSignals("antigravity", { home: fakeHome, readFile: noFiles });
assert.deepEqual(r.signals, {});
assert.ok(r.missing);

// --- copilot: data record only; copilotFree -> accessTypeSku "free" -------
r = readSignals("copilot", { home: fakeHome, readFile: noFiles, data: { plan: "Copilot Pro", copilotFree: true } });
assert.equal(r.signals.plan, "Copilot Pro");
assert.equal(r.signals.accessTypeSku, "free");
assert.equal(r.missing, null);
r = readSignals("copilot", { home: fakeHome, readFile: noFiles, data: { plan: "Copilot Pro" } });
assert.equal(r.signals.accessTypeSku, undefined);
r = readSignals("copilot", { home: fakeHome, readFile: noFiles });
assert.deepEqual(r.signals, {});
assert.ok(r.missing);

// --- failures: missing file, bad JSON, unknown agent, throwing readFile ----
r = readSignals("claude", { home: fakeHome, readFile: noFiles });
assert.deepEqual(r.signals, {}); assert.ok(r.missing);
r = readSignals("codex", { home: fakeHome, readFile: makeRead({ [codexFile]: "{not json" }) });
assert.deepEqual(r.signals, {}); assert.ok(r.missing);
r = readSignals("grok", { home: fakeHome, readFile: makeRead({ [grokFile]: JSON.stringify({ payload: "also not json" }) }) });
assert.deepEqual(r.signals, {}); assert.ok(r.missing);
r = readSignals("kimi", { home: fakeHome, readFile: noFiles });
assert.deepEqual(r.signals, {}); assert.ok(r.missing);
r = readSignals("claude", { home: fakeHome, readFile: boom });
assert.deepEqual(r.signals, {}); assert.ok(r.missing);

// --- detectAll: each data shape picks the agent's own record ---------------
const catalog = { agents: { antigravity: { plans: [
  { id: "free", name: "Free" },
  { id: "google-ai-ultra-5x", name: "Google AI Ultra 5x" },
  { id: "google-ai-ultra-20x", name: "Google AI Ultra 20x" },
] } } };
const shapes = [
  [{ id: "antigravity", plan: "Free" }, { id: "copilot", plan: "Max" }],          // array
  { antigravity: { plan: "Free" }, copilot: { plan: "Max" } },                        // id map
  { agents: { antigravity: { plan: "Free" }, copilot: { plan: "Max" } } },            // { agents: {...} }
];
for (const data of shapes) {
  const all = detectAll(["antigravity"], { home: fakeHome, catalog, data, readFile: noFiles });
  assert.equal(all.antigravity.plan, "free", JSON.stringify(data));
  assert.equal(all.antigravity.known, true);
}
// a non-matching record is not picked up: copilot's plan must not leak into antigravity
{
  const all = detectAll(["antigravity"], { home: fakeHome, catalog, data: shapes[2], readFile: noFiles });
  assert.equal(all.antigravity.plan, "free");
}
// a saved pick is applied when it is one of the candidates
{
  const all = detectAll(["antigravity"], {
    home: fakeHome, catalog,
    data: { agents: { antigravity: { plan: "Ultra" } } },
    picks: { antigravity: { plan: "google-ai-ultra-5x" } },
    readFile: noFiles,
  });
  assert.equal(all.antigravity.plan, "google-ai-ultra-5x");
  assert.equal(all.antigravity.pickedByYou, true);
}
// detectAll never throws even when readFile does
{
  const all = detectAll(["claude", "codex", "grok", "copilot"], { home: fakeHome, catalog, data: null, readFile: boom });
  for (const id of ["claude", "codex", "grok", "copilot"]) assert.ok(all[id].missing, `${id} missing reason`);
}

console.log("plan-signals: tests passed");
