// keyringLoginOk: judgeAll probes each opted-in keyring agent's real login
// lookup ONCE per call (constance-keyring-login.mjs loginReadable — the secret
// is discarded inside, only a boolean comes back) and judge() adds the
// "login handed per job" note — the thing that lets a sandboxed keyring agent
// be available — only when the probe succeeded. A failed probe leaves the
// ordinary "can't run sandboxed: its login is in the desktop keyring..." skip,
// so a keyring login that can't actually be read never marks the agent
// available (job 1506: copilot was judged available on config alone and the
// launch then failed "keyring lookup failed for copilot").
//
// `keyringRun` injects the lookup so the real keyring is NEVER touched here.
import assert from "node:assert/strict";
import { judgeAll } from "./constance-agents.mjs";
import { sandboxProblem } from "./constance-sandbox.mjs";
import { loginReadable } from "./constance-keyring-login.mjs";

const now = Date.UTC(2026, 11, 1, 12);
const ag = (id, extra = {}) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }], ...extra });
// sandboxProblem is the real verdict, so the sandboxed-keyring refusal and the
// prepared-login placeholder check are exactly what the panel/launch see.
const opts = (keyringLogin, run) => ({
  sandbox: (id) => sandboxProblem(id, []),
  keyringAgents: [],
  keyringLogin,
  keyringRun: run,
  pauses: {},
});

// ---- loginReadable itself: a boolean only, the secret is never returned.
{
  assert.equal(loginReadable("copilot", { run: () => "gho_secret\n" }), true, "a non-empty lookup reads as readable");
  assert.equal(loginReadable("copilot", { run: () => "" }), false, "an empty lookup is not readable");
  assert.equal(loginReadable("copilot", { run: () => { throw new Error("keyring locked"); } }), false, "a throwing lookup is not readable");
  assert.equal(loginReadable("copilot", { run: () => "   \n" }), true, "whitespace still counts as a secret (never inspected)");
  assert.equal(loginReadable("no-such-agent", { run: () => "x" }), false, "unknown agent: false, run never called");
  for (const v of [loginReadable("copilot", { run: () => "s3cret" }), loginReadable("cursor", { run: () => { throw 0; } })])
    assert.equal(typeof v, "boolean", "only a boolean ever comes back — never the secret");
}

// ---- Probe fails: copilot keeps the ordinary sandboxed-keyring skip.
{
  const calls = [];
  const run = (attrs) => { calls.push(attrs); throw new Error("keyring lookup failed for copilot"); };
  const rows = judgeAll({ generatedAt: now - 60e3, agents: [ag("copilot")] }, now, opts({ copilot: true }, run));
  const c = rows.find((r) => r.id === "copilot");
  assert.equal(c.available, false, "an unreadable keyring login must not mark copilot available");
  assert.match(c.reason, /can't run sandboxed: its login is in the desktop keyring/, "the ordinary keyring skip line, no per-job note");
  assert.doesNotMatch(c.reason, /login handed per job/, "no handed-login note on a failed probe");
  assert.equal(calls.length, 1, "the lookup ran exactly once per judgeAll");
}

// ---- Probe succeeds: copilot is available with the per-job login note.
{
  const calls = [];
  const run = (attrs) => { calls.push(attrs); return "gho_secret\n"; };
  const rows = judgeAll({ generatedAt: now - 60e3, agents: [ag("copilot")] }, now, opts({ copilot: true }, run));
  const c = rows.find((r) => r.id === "copilot");
  assert.equal(c.available, true, "a readable keyring login lets the sandboxed agent run");
  assert.match(c.reason, /login handed per job, no keyring/);
  assert.equal(calls.length, 1);
}

// ---- Duplicate agents in one snapshot still probe once.
{
  let n = 0;
  const run = () => { n++; return "s"; };
  judgeAll({ generatedAt: now - 60e3, agents: [ag("copilot"), ag("copilot")] }, now, opts({ copilot: true }, run));
  assert.equal(n, 1, "keyringLoginOk is computed once per agent id per judgeAll");
}

// ---- An agent not opted in is never probed (and keeps the opt-in skip).
{
  const calls = [];
  const run = (attrs) => { calls.push(attrs); return "s"; };
  const rows = judgeAll({ generatedAt: now - 60e3, agents: [ag("copilot"), ag("grok")] }, now,
    opts({ copilot: false }, run));
  assert.equal(calls.length, 0, "no opted-in agent -> the lookup never runs");
  const c = rows.find((r) => r.id === "copilot");
  assert.equal(c.available, false);
  assert.match(c.reason, /can't run sandboxed: its login is in the desktop keyring/);
  assert.equal(rows.find((r) => r.id === "grok")?.available, true, "unrelated agents are unaffected");
}

// ---- Opted in but not in this snapshot: nothing to judge, nothing probed.
{
  let n = 0;
  const run = () => { n++; return "s"; };
  judgeAll({ generatedAt: now - 60e3, agents: [ag("grok")] }, now, opts({ copilot: true }, run));
  assert.equal(n, 0, "only agents being judged are probed");
}

console.log("constance-agents.keyprobe: tests passed");
