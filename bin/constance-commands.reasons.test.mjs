// `node bin/constance.mjs agents` (constance-commands.mjs agentsCmd): every
// skip line now ends with "  → <next>" from judge()'s reasonKey/next
// (bin/constance-reasons.mjs). Drives the REAL command in a child process
// against a mktemp fake HOME + XDG_STATE_HOME with seeded data.json records
// for sign-in expired, keyring locked, at N%, network down, a paused agent,
// a Settings-off agent and one available fallback. The keyring probe is
// answered from a pre-seeded keyring-probe-cache.json so the real
// secret-tool is never touched. Scratch dirs via makeScratchDir — never the
// plugin folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const root = makeScratchDir("constance-commands-reasons-", { bases: ["/var/tmp", os.tmpdir()] });
assert.ok(root, "scratch root");
const home = path.join(root, "home");
const state = path.join(root, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const cdir = path.join(tabs, "constance");
fs.mkdirSync(cdir, { recursive: true });

const now = Date.now();
// settings.json: copilot's per-job keyring login is on (but the probe finds
// no saved secret -> keyring-locked); antigravity is opted into the
// whole-keyring switch so the sandbox lets it through to the network check.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constanceKeyringAgents: ["antigravity"],
  constanceKeyringLogin: { copilot: true },
}));
// judgeAll's probe cache key is `<agent> <JSON([keyringLogin, keyringAgents])>
// default`; a fresh ok:false entry for copilot means "lookup found nothing"
// without ever running secret-tool.
const settingsKey = JSON.stringify([{ copilot: true }, ["antigravity"]]);
fs.writeFileSync(path.join(cdir, "keyring-probe-cache.json"), JSON.stringify({
  [`copilot ${settingsKey} default`]: { at: now, ok: false },
}));
fs.writeFileSync(path.join(cdir, "jobs.json"), JSON.stringify({ goal: null, jobs: [], next: 1, guards: {} }));
fs.writeFileSync(path.join(cdir, "agent-pauses.json"), JSON.stringify({
  devin: { reason: "at its wall", at: now, until: now + 3600e3 },
}));
const lim = (percent) => [{ title: "Weekly", percent }];
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({
  generatedAt: now,
  agents: [
    { id: "claude", installed: true, signedIn: true, limits: lim(0.2) },
    { id: "grok", installed: true, signedIn: false, status: "Sign-in expired — run `grok login`.", limits: lim(0.2) },
    { id: "copilot", installed: true, signedIn: true, limits: lim(0.2) },
    { id: "codex", installed: true, signedIn: true, limits: lim(0.9) },
    { id: "antigravity", installed: true, signedIn: true, cantRead: "fetch failed: getaddrinfo ENOTFOUND api.example.com", limits: lim(0.2) },
    { id: "devin", installed: true, signedIn: true, limits: lim(0.2) },
    { id: "kilo", installed: true, signedIn: true, limits: [] },
  ],
}));

const constance = fileURLToPath(new URL("./constance.mjs", import.meta.url));
const env = { ...process.env, HOME: home, XDG_STATE_HOME: state };
delete env.CONSTANCE_INSTANCE;
const r = spawnSync(process.execPath, [constance, "agents"], { env, encoding: "utf8", timeout: 120e3 });
assert.equal(r.status, 0, `constance agents exited ${r.status}: ${r.stderr.slice(-800)}`);
const lines = r.stdout.trim().split("\n");
const lineOf = (id) => lines.find((l) => l.includes(id));

// Each seeded skip keeps its old reason string AND gains a "  → next" step.
const cases = [
  ["claude", "Claude works only as Lead Chef", '→ turn on "Claude may work as a worker" in Settings'],
  ["grok", "sign-in needed", "→ sign in to grok again with its own login command"],
  ["copilot", "desktop keyring", "→ unlock your desktop keyring (log in to the desktop session)"],
  ["codex", "at 90% of a limit", "→ it resets on its own; Constance uses it again after"],
  ["antigravity", "can't read its limits", "→ check your connection; it retries by itself"],
  ["devin", "paused: at its wall", "→ it retries by itself at the pause's retry time"],
];
for (const [id, reasonPart, nextPart] of cases) {
  const l = lineOf(id);
  assert.ok(l, `no agents line for ${id}:\n${r.stdout}`);
  assert.ok(l.startsWith("skip"), `${id} should be a skip line: ${l}`);
  assert.ok(l.includes(reasonPart), `${id} lost its reason string: ${l}`);
  assert.ok(l.includes(nextPart), `${id} missing its next step: ${l}`);
}

// The available fallback prints AVAILABLE and no next step.
const kilo = lineOf("kilo");
assert.ok(kilo, `no agents line for kilo:\n${r.stdout}`);
assert.ok(kilo.startsWith("AVAILABLE"), `kilo should be available: ${kilo}`);
assert.ok(!kilo.includes("→"), `an available agent carries no next step: ${kilo}`);

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-commands.reasons.test.mjs: ok");
