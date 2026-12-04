// constance-statusview.mjs: judge()'s reasonKey/next reach the status payload.
// Every agents[] row carries reasonKey/next (null on an available agent), the
// scorecard's idle rows carry the same reason + next, and a paused or
// needs-owner goal carries goal.pause {reason, next} in BOTH the full payload
// and `status --brief`. Same fake-HOME harness as constance-statusview.test.mjs;
// the keyring probe is answered from a seeded cache so secret-tool never runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { makeScratchDir } from "./scratch-root.mjs";

const root = makeScratchDir("constance-statusview-reasons-", { bases: ["/var/tmp", os.tmpdir()] });
assert.ok(root, "scratch root");
const home = path.join(root, "home");
const project = path.join(root, "project");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(project, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
const CDB = path.join(TABS, "constance");
fs.mkdirSync(CDB, { recursive: true });

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

const now = Date.now();
fs.writeFileSync(path.join(TABS, "settings.json"), JSON.stringify({
  constanceKeyringAgents: ["antigravity"],
  constanceKeyringLogin: { copilot: true },
}));
const settingsKey = JSON.stringify([{ copilot: true }, ["antigravity"]]);
fs.writeFileSync(path.join(CDB, "keyring-probe-cache.json"), JSON.stringify({
  [`copilot ${settingsKey} default`]: { at: now, ok: false },
}));
const lim = (percent) => [{ title: "Weekly", percent }];
const writeData = () => fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({
  generatedAt: Date.now(),
  agents: [
    { id: "claude", installed: true, signedIn: true, limits: lim(0.2) },
    { id: "grok", installed: true, signedIn: false, status: "Sign-in expired — run `grok login`.", limits: lim(0.2) },
    { id: "copilot", installed: true, signedIn: true, limits: lim(0.2) },
    { id: "codex", installed: true, signedIn: true, limits: lim(0.9) },
    { id: "antigravity", installed: true, signedIn: true, cantRead: "fetch failed: getaddrinfo ENOTFOUND api.example.com", limits: lim(0.2) },
    { id: "kilo", installed: true, signedIn: true, limits: [] },
  ],
}));
writeData();
const writeJobs = (goal) => fs.writeFileSync(store.file, JSON.stringify({ goal, jobs: [], next: 1, guards: {} }));
writeJobs({ id: "g1", text: "1. Do a thing", dir: project, items: ["Do a thing"], status: "paused", pauseReason: "waiting for a reset", startedAt: now - 3600e3 });

const agentOf = (p, id) => p.agents.find((a) => a.id === id);
const idleOf = (p, id) => p.board.scorecard.idle.find((x) => x.agent === id);

// ---- agents[] rows: reasonKey + next on every skip, null on available ----
const p = V.statusPayload();
const expected = {
  claude: ["setting-off", "turn on \"Claude may work as a worker\" in Settings"],
  grok: ["signin-expired", "sign in to grok again with its own login command"],
  copilot: ["keyring-locked", "unlock your desktop keyring (log in to the desktop session)"],
  codex: ["limit-pct", "it resets on its own; Constance uses it again after the reset"],
  antigravity: ["network", "check your connection; it retries by itself"],
};
for (const [id, [key, next]] of Object.entries(expected)) {
  const a = agentOf(p, id);
  assert.ok(a, `agents[] missing ${id}`);
  assert.equal(a.reasonKey, key, `${id} reasonKey`);
  assert.equal(a.next, next, `${id} next`);
  assert.equal(typeof a.reason, "string");
  assert.ok(a.reason.length > 0, `${id} keeps its reason string`);
}
{
  const k = agentOf(p, "kilo");
  assert.ok(k.available, "kilo is the free-models-only fallback");
  assert.equal(k.reasonKey, null, "an available agent carries no reasonKey");
  assert.equal(k.next, null, "an available agent carries no next");
}

// ---- scorecard idle rows carry the same reason + next ----
for (const id of Object.keys(expected)) {
  const row = idleOf(p, id);
  assert.ok(row, `scorecard idle missing ${id}`);
  assert.equal(row.reasonKey, expected[id][0], `${id} idle reasonKey`);
  assert.equal(row.next, expected[id][1], `${id} idle next`);
  assert.ok(row.reason && row.reason.length > 0, `${id} idle keeps a reason`);
}
{
  const row = idleOf(p, "kilo");
  assert.ok(row, "kilo idle row");
  assert.equal(row.next, null, "an available agent's idle row has no next");
}

// ---- goal.pause: paused goal, then needs-owner, then running ----
assert.deepEqual(p.goal.pause, { reason: "waiting for a reset", next: "it retries by itself at the pause's retry time" });

// `status --brief` carries the same goal.pause (inside goal — the brief's
// top-level shape is pinned by constance-statusspeed.test.mjs).
{
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => { writes.push(String(s)); return true; };
  try { V.statusBrief(); } finally { process.stdout.write = orig; }
  const brief = JSON.parse(writes.join(""));
  assert.deepEqual(brief.goal.pause, p.goal.pause, "brief goal.pause matches the full payload's");
  assert.ok(!("handoff" in brief.goal), "brief still drops goal.handoff");
  assert.ok(!("agents" in brief), "brief keeps its pinned top-level shape");
}

writeJobs({ id: "g1", text: "1. Do a thing", dir: project, items: ["Do a thing"], status: "stopped", needsOwner: "Pick a database.", startedAt: now - 3600e3 });
{
  const p2 = V.statusPayload();
  assert.deepEqual(p2.goal.pause, { reason: "Pick a database.", next: "answer it, then the queue moves on" });
}

writeJobs({ id: "g1", text: "1. Do a thing", dir: project, items: ["Do a thing"], status: "running", startedAt: now - 3600e3 });
{
  const p3 = V.statusPayload();
  assert.ok(!("pause" in p3.goal), "a running goal carries no pause");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.reasons.test.mjs: ok");
