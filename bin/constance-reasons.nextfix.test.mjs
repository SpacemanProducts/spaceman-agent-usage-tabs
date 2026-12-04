// The two next-step wording fixes (job 1589):
//  - limit-pct's next is a complete sentence — "(in 2h 10m) ... after that"
//    when the fullest meter reports a resetsAt, "... after the reset" when it
//    doesn't — never the old dangling "... again after".
//  - keyring-optin's next names the safer per-job-login switch
//    (KEYRING_SWITCHES[id].safer), not the whole-keyring one.
// judge() is driven with seeded records; the fake HOME keeps any state-dir
// reads inside scratch.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { makeScratchDir } from "./scratch-root.mjs";

const root = makeScratchDir("constance-nextfix-", { bases: ["/var/tmp", os.tmpdir()] });
assert.ok(root, "scratch root");
process.env.HOME = path.join(root, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });

const { judge } = await import("./constance-agents.mjs");
const { sandboxProblem } = await import("./constance-sandbox.mjs");

const now = Date.UTC(2026, 11, 4, 12);
const fresh = { now, generatedAt: now - 60e3 };
const ag = (id, limits, extra = {}) => ({
  id, name: id === "cursor" ? "Cursor" : id, installed: true, signedIn: true, limits, ...extra,
});

// A next step must be a complete sentence: non-empty, no unfilled
// placeholder, and never ending on a dangling word (preposition/article).
const DANGLING = /\b(?:after|before|in|on|at|for|with|without|the|a|an|to|of|by|from|until|over|under|its|it)\s*$/i;
const checkNext = (v, label) => {
  assert.equal(typeof v.next, "string", `${label}: next is a string`);
  assert.ok(v.next.trim() !== "", `${label}: non-empty next`);
  assert.ok(!v.next.includes("{"), `${label}: no placeholder left: ${JSON.stringify(v.next)}`);
  assert.ok(!DANGLING.test(v.next.trim()), `${label}: next ends in a dangling word: ${JSON.stringify(v.next)}`);
};

// ---- limit-pct at 90%, fullest meter WITH a reset time ----
{
  const resetsAt = new Date(now + (2 * 3600 + 10 * 60) * 1000).toISOString();
  const v = judge(ag("codex", [{ title: "Weekly", percent: 0.9, resetsAt }]), fresh);
  assert.equal(v.reasonKey, "limit-pct");
  assert.equal(v.reason, "at 90% of a limit");
  assert.equal(v.next, "it resets on its own (in 2h 10m); Constance uses it again after that");
  checkNext(v, "limit-pct with resetsAt");
}

// ---- limit-pct at 90%, fullest meter WITHOUT a reset time ----
{
  const v = judge(ag("codex", [{ title: "Weekly", percent: 0.9 }]), fresh);
  assert.equal(v.reasonKey, "limit-pct");
  assert.equal(v.next, "it resets on its own; Constance uses it again after the reset");
  checkNext(v, "limit-pct without resetsAt");
}

// ---- limit-pct with a reset time already past (or garbage): generic wording ----
for (const [label, resetsAt] of [
  ["past", new Date(now - 60e3).toISOString()],
  ["garbage", "not-a-date"],
  ["empty", ""],
]) {
  const v = judge(ag("codex", [{ title: "Weekly", percent: 0.9, resetsAt }]), fresh);
  assert.equal(v.reasonKey, "limit-pct", label);
  assert.equal(v.next, "it resets on its own; Constance uses it again after the reset", label);
  checkNext(v, `limit-pct ${label} resetsAt`);
}

// ---- keyring-optin: next names the safer switch, not the whole-keyring one ----
{
  const v = judge(ag("cursor", [{ title: "Weekly", percent: 0.2 }]), {
    ...fresh,
    sandbox: (x) => sandboxProblem(x, []),
    keyringAgents: [],
    keyringLogin: {},
  });
  assert.equal(v.available, false);
  assert.equal(v.reasonKey, "keyring-optin");
  assert.equal(v.next, 'turn on "Cursor: pass only its own login into the sandbox" in Settings');
  assert.ok(!v.next.includes("Cursor may use the desktop keyring"), "next must not name the whole-keyring switch");
  checkNext(v, "cursor keyring-optin");
}

// The same fix applies to the other keyring agents (copilot, antigravity).
for (const id of ["copilot", "antigravity"]) {
  const v = judge(ag(id, [{ title: "Weekly", percent: 0.2 }]), {
    ...fresh,
    sandbox: (x) => sandboxProblem(x, []),
    keyringAgents: [],
    keyringLogin: {},
  });
  assert.equal(v.reasonKey, "keyring-optin", id);
  assert.ok(v.next.includes("pass only its own login into the sandbox"), `${id}: next names the safer switch (${v.next})`);
  checkNext(v, `${id} keyring-optin`);
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-reasons.nextfix.test.mjs: ok");
