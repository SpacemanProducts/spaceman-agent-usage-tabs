// bin/constance-agents.mjs + constance-pauses.mjs wiring: judge() skips an
// agent Constance paused (reason "paused: <why>") until the pause's retry
// time, and judgeAll un-pauses it once that time passed — agent-pauses.json
// expired entries are dropped and pruned by activePauses(). judge() itself
// stays pure: it only sees the `pauses` map it is handed; judgeAll reads the
// state dir once (instance-aware, like constance-ctx's store dir).
//
// Run with an isolated HOME so the real constance state dir is never touched:
//   HOME=$(mktemp -d) env -u XDG_STATE_HOME node bin/constance-agents.pause.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { judge, judgeAll } from "./constance-agents.mjs";
import { pauseAgent, activePauses } from "./constance-pauses.mjs";
import { stateDir } from "./constance-jobs.mjs";
import { stateDir as instanceStateDir } from "./constance-instances.mjs";

const savedHome = process.env.HOME, savedXdg = process.env.XDG_STATE_HOME, savedInst = process.env.CONSTANCE_INSTANCE;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-agents-pause-"));
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
delete process.env.CONSTANCE_INSTANCE;

const now = Date.UTC(2026, 10, 30, 12);
const MIN = 60e3;
const at = { now, generatedAt: now - 60e3 };
const ag = (id, extra = {}) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }], ...extra });
const dir = stateDir();           // <home>/.local/state/omarchy/agent-usage-tabs/constance
const pauseFile = path.join(dir, "agent-pauses.json");

try {
  // judge() is pure: no pauses option means no pause, whatever the file says.
  assert.equal(judge(ag("grok"), at).available, true, "no pauses map: not paused");

  // A hand-built pauses map pauses until `until`; the reason reads "paused: <why>".
  const paused = judge(ag("grok"), { ...at, pauses: { grok: { reason: "usage quota exhausted", at: now - MIN, until: now + 10 * MIN } } });
  assert.equal(paused.available, false);
  assert.equal(paused.reason, "paused: usage quota exhausted");
  // An empty pause reason still reads plainly.
  assert.equal(judge(ag("grok"), { ...at, pauses: { grok: { reason: "", at: now, until: now + MIN } } }).reason, "paused");
  // Until passed (or garbage): the same map no longer pauses — judge re-checks.
  assert.equal(judge(ag("grok"), { ...at, now: now + 11 * MIN, pauses: { grok: { reason: "x", at: now, until: now + 10 * MIN } } }).available, true, "expired until un-pauses");
  assert.equal(judge(ag("grok"), { ...at, pauses: { grok: { reason: "x", until: "junk" } } }).available, true, "no usable until: not paused");
  // Only the paused agent is held; others judge normally.
  const mix = judgeAll({ generatedAt: now - 60e3, agents: [ag("grok"), ag("codex")] }, now,
    { pauses: { grok: { reason: "wall", at: now, until: now + MIN } } });
  assert.equal(mix.find((r) => r.id === "grok").reason, "paused: wall");
  assert.equal(mix.find((r) => r.id === "codex").available, true);

  // judgeAll's default path reads agent-pauses.json from the state dir.
  pauseAgent(dir, "grok", { reason: "The agent's usage quota or limit is exhausted", until: now + 20 * MIN, now: now - MIN });
  pauseAgent(dir, "devin", { reason: "", until: now + 5 * MIN, now: now - MIN });
  const rows = judgeAll({ generatedAt: now - 60e3, agents: [ag("grok"), ag("codex"), ag("devin")] }, now);
  assert.equal(rows.find((r) => r.id === "grok").reason, "paused: The agent's usage quota or limit is exhausted");
  assert.equal(rows.find((r) => r.id === "devin").reason, "paused");
  assert.equal(rows.find((r) => r.id === "codex").available, true, "an unpaused agent is untouched");

  // pauses: null opts out of the file entirely.
  const off = judgeAll({ generatedAt: now - 60e3, agents: [ag("grok")] }, now, { pauses: null });
  assert.equal(off[0].available, true, "pauses: null ignores agent-pauses.json");

  // Past devin's retry time it is un-paused — and the expired entry is pruned.
  const later = now + 6 * MIN;
  const after = judgeAll({ generatedAt: later - 60e3, agents: [ag("devin"), ag("grok")] }, later);
  assert.equal(after.find((r) => r.id === "devin").available, true, "retry time passed: devin works again");
  assert.equal(after.find((r) => r.id === "grok").reason, "paused: The agent's usage quota or limit is exhausted", "grok's later pause still holds");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(pauseFile, "utf8"))), ["grok"], "the expired pause was pruned");

  // Past grok's too: nothing paused, file emptied.
  const done = now + 21 * MIN;
  const cleared = judgeAll({ generatedAt: done - 60e3, agents: [ag("grok")] }, done);
  assert.equal(cleared[0].available, true);
  assert.deepEqual(activePauses(dir, done), {});

  // Instance B reads its own -b state dir, not A's.
  process.env.CONSTANCE_INSTANCE = "B";
  const bdir = instanceStateDir("B", dir);
  pauseAgent(bdir, "grok", { reason: "held for B", until: now + MIN, now });
  const brows = judgeAll({ generatedAt: now - 60e3, agents: [ag("grok")] }, now);
  assert.equal(brows[0].reason, "paused: held for B", "CONSTANCE_INSTANCE=B pauses come from the -b dir");
} finally {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  if (savedXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedXdg;
  if (savedInst === undefined) delete process.env.CONSTANCE_INSTANCE; else process.env.CONSTANCE_INSTANCE = savedInst;
  fs.rmSync(home, { recursive: true, force: true });
}
console.log("constance-agents.pause.test.mjs: ok");
