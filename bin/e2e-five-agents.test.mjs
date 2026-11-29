// e2e-five-agents.test.mjs — the five lead-capable agents end to end, with a
// mktemp fake home/state, fake agent CLIs on PATH and data.json fixtures:
//
//  (a) Each of claude, codex, grok, antigravity and copilot as Constance's
//      brain: pickBrain() accepts it once its opt-ins are in settings,
//      topModel() picks a model off its data.json entry, brainCommand() builds
//      the argv, the fake CLI on PATH runs with exactly that argv, and the
//      output parses the way the driver reads it (agy's --output-format json
//      through judgeResult(); the others' report text through brainWall()).
//  (b) codex, grok, antigravity and copilot judged as workers by
//      judge()/judgeAll() with readable limits under 85% and an injected
//      sandbox check; claude is refused as a worker — the claudeWorker judge
//      option lifts the Lead Chef refusal but claude has no LAUNCH entry, and
//      no settings key (constanceClaudeWorker) is wired to the option yet, so
//      today the owner can't turn it on (TODO printed below).
//  (c) An Antigravity Ultra data.json (plan {id:"ultra-20x",
//      priceUsdMonth:200}) makes brainWorkerReason() return null (the brain's
//      agent may double as a worker); a Pro plan returns the refusal.
//  (d) A Claude Pro user is unchanged: with no constanceBrain set the brain
//      stays claude.
//
// No real agent CLI, no real home folder, no network: env is set BEFORE the
// constance-ctx import, scratch dirs live under /var/tmp and are removed at
// the end.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { pickBrain, BRAINS, topModel, brainCommand, brainWall } from "./constance-brain.mjs";
import { judge, judgeAll } from "./constance-agents.mjs";
import { judgeResult } from "./agy-headless.mjs";

// Scratch root: /var/tmp first (the job rules), then the usual fallbacks.
let root = "";
for (const base of ["/var/tmp", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { root = fs.mkdtempSync(path.join(base, "constance-five-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-five-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
const home = path.join(root, "home");
const bin = path.join(root, "bin");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(bin);
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

// constance-ctx reads HOME/XDG_STATE_HOME at import time (its store dir), so
// it is imported only now that both point at the scratch home.
const { brainWorkerReason, brainNow, agentOf, readData } = await import("./constance-ctx.mjs");

const writeJSON = (name, data) => fs.writeFileSync(path.join(TABS, name), JSON.stringify(data));
const writeData = (agents) => writeJSON("data.json", { generatedAt: Date.now(), agents });
const writeSettings = (s) => writeJSON("settings.json", s);
const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const agent = (id, extra = {}) => ({
  id, name: id, installed: true, signedIn: true,
  limits: [{ title: "Weekly", percent: 0.2, resetsAt: soon(150) }],
  ...extra,
});

// The five lead-capable agents, each with a live model list topModel() can
// pick from (AGY_RANK names for claude/antigravity, live-list picks for the
// rest) and one readable limit well under the red line.
const MODELS = {
  claude: [{ id: "opus", name: "Claude Opus 5.5" }],
  antigravity: [{ id: "claude-opus-4-6", name: "Claude Opus 4.6" }],
  grok: [{ id: "grok-4.7", name: "Grok 4.7", default: true }],
  codex: [{ id: "gpt-5.3-codex", name: "GPT-5.3 Codex" }],
  copilot: [{ id: "gpt-5", name: "GPT-5", recommended: true }],
};
const data = { generatedAt: Date.now(), agents: Object.keys(BRAINS).map((id) => agent(id, { models: MODELS[id] })) };
writeData(data.agents);
writeSettings({});

// The opt-ins pickBrain() demands per brain (constance-brain.mjs BRAIN_NEEDS):
// antigravity the keyring list, grok/codex/copilot the unsandboxed list,
// copilot both, claude nothing.
const BRAIN_SETTINGS = {
  claude: {},
  antigravity: { constanceKeyringAgents: ["antigravity"] },
  grok: { constanceBrainUnsandboxed: ["grok"] },
  codex: { constanceBrainUnsandboxed: ["codex"] },
  copilot: { constanceKeyringAgents: ["copilot"], constanceBrainUnsandboxed: ["copilot"] },
};

// Fake agent CLIs on PATH: each records its argv as JSON and prints the
// canned output its real CLI's --output-format would produce. agy answers
// the JSON result object the driver parses with judgeResult(); the other
// brains answer plain report text (the driver scans it with brainWall).
const ARGV_LOG = path.join(root, "argv.jsonl");
const REPORT = { claude: "Report: claude done.", codex: "Report: codex done.", grok: "Report: grok done.", copilot: "Report: copilot done." };
for (const [id, spec] of Object.entries(BRAINS)) {
  const out = id === "antigravity"
    ? '{"status":"success","text":"Report: antigravity done.","usage":{"input_tokens":10,"output_tokens":5}}'
    : REPORT[id];
  fs.writeFileSync(path.join(bin, spec.cli), `#!/bin/bash
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify({cmd:"${spec.cli}", args:process.argv.slice(2)})+"\\n")' "${ARGV_LOG}" "$@"
printf '%s\\n' '${out}'
`, { mode: 0o755 });
}
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
const recordedArgv = () => {
  try { return fs.readFileSync(ARGV_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
};

try {
  // ---- (a) each agent as the brain: pick -> model -> argv -> fake CLI run -> parsed result.
  for (const id of Object.keys(BRAINS)) {
    const settings = { ...BRAIN_SETTINGS[id], constanceBrain: id };
    const b = pickBrain(settings);
    assert.equal(b.id, id, `${id}: pickBrain honors the setting`);
    assert.equal(b.ok, true, `${id}: pickBrain ok with its opt-ins (${b.why})`);
    assert.equal(b.cli, BRAINS[id].cli);

    const entry = agentOf(data, id);
    const model = topModel(entry, settings);
    assert.ok(model && model.id, `${id}: topModel picks a live model`);

    const role = `ROLE-${id}`;
    const prompt = `PROMPT-${id}`;
    const { cmd, args } = brainCommand({ brain: b.id, model: model.id, role, prompt, session: "sess-1", resume: false });
    assert.equal(cmd, BRAINS[id].cli, `${id}: brainCommand targets its own CLI`);
    assert.ok(Array.isArray(args) && args.length > 0, `${id}: brainCommand builds argv`);
    const flat = JSON.stringify(args);
    assert.ok(flat.includes(role) && flat.includes(prompt), `${id}: role and prompt reach the argv`);
    if (id === "claude") {
      assert.ok(args.includes("--append-system-prompt") && args.includes("--session-id"), "claude keeps its system-prompt/session flags");
    } else {
      assert.ok(!args.includes("--append-system-prompt"), `${id}: no system-prompt flag; the role rides inside the prompt`);
    }

    // Run the fake CLI exactly as the driver would (cwd = a scratch dir).
    const runDir = path.join(root, `run-${id}`); fs.mkdirSync(runDir);
    const r = spawnSync(cmd, args, { env, cwd: runDir, encoding: "utf8" });
    assert.equal(r.status, 0, `${id}: fake CLI exits 0 (${r.stderr})`);
    const last = recordedArgv().filter((a) => a.cmd === cmd).at(-1);
    assert.ok(last, `${id}: the fake ${cmd} recorded its argv`);
    assert.ok(JSON.stringify(last.args).includes(prompt), `${id}: the CLI saw the prompt argument`);

    // The parsed result, the way constance-driverloop reads a finished run.
    const report = String(r.stdout || "").trim();
    if (id === "antigravity") {
      const j = judgeResult({ code: r.status, stdout: report });
      assert.equal(j.ok, true, `agy JSON result parses ok (${j.why})`);
      assert.equal(j.status, "success");
      assert.equal(j.text, "Report: antigravity done.");
      assert.deepEqual(j.tokens, { input: 10, output: 5, total: 15 }, "reported usage fields parse");
    } else {
      assert.ok(report.length > 0, `${id}: the report text is non-empty`);
      assert.equal(brainWall(id, report, Date.now(), entry.limits), null, `${id}: a clean report scans as no wall`);
    }
  }
  console.log("e2e-five-agents (a) brains: claude, codex, grok, antigravity, copilot each picked, commanded, run fake and parsed — ok");

  // ---- (b) the same four (not claude) judged as workers; claude only via the option.
  const workerData = { generatedAt: Date.now(), agents: ["codex", "grok", "antigravity", "copilot", "claude"].map((id) => agent(id, { models: MODELS[id] })) };
  const boxed = () => ""; // injected sandbox check: every agent can be sandboxed
  const rows = judgeAll(workerData, Date.now(), { sandbox: boxed });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const id of ["codex", "grok", "antigravity", "copilot"]) {
    assert.equal(byId[id].available, true, `${id} is an available worker: ${byId[id].reason}`);
    assert.match(byId[id].reason, /under its limits/);
  }
  assert.equal(byId.claude.available, false, "claude is never a worker by default");
  assert.match(byId.claude.reason, /Lead Chef/, `claude's refusal names the rule: ${byId.claude.reason}`);
  // The same holds through judge() directly, and a sandbox that says no
  // refuses the workers before any limit reading matters.
  const one = judge(agent("grok"), { now: Date.now(), generatedAt: Date.now(), sandbox: boxed });
  assert.equal(one.available, true);
  const noBox = judgeAll(workerData, Date.now(), { sandbox: () => "bwrap missing" });
  for (const r of noBox.filter((x) => x.id !== "claude"))
    assert.equal(r.reason, "can't run sandboxed: bwrap missing", `${r.id} refused without a sandbox`);
  // claudeWorker exists as a judge() option and lifts the Lead Chef refusal,
  // but claude has no LAUNCH entry, so it is still refused ("no headless
  // launch known"). TODO(constanceClaudeWorker): no settings key is wired to
  // the option either — judged() in constance-ctx.mjs calls judgeAll without
  // claudeWorker — so the owner has no way to turn "Claude may work as a
  // worker" on today; this asserts today's refusal plus how far the option
  // gets once it is passed.
  const claudeEntry = workerData.agents.find((a) => a.id === "claude");
  const now = Date.now();
  assert.equal(judge(claudeEntry, { now, generatedAt: now, sandbox: boxed }).available, false, "settings can't enable it yet");
  const opted = judge(claudeEntry, { now, generatedAt: now, sandbox: boxed, claudeWorker: true });
  assert.equal(opted.available, false, "claude still has no headless launch even opted in");
  assert.equal(opted.reason, "no headless launch known", `the Lead Chef refusal lifts first: ${opted.reason}`);
  console.log("e2e-five-agents (b) workers: codex/grok/antigravity/copilot available sandboxed, claude refused — TODO: constanceClaudeWorker setting not wired to judgeAll yet");

  // ---- (c) the brain's agent doubles as a worker only on a large plan with room.
  const agyUltra = agent("antigravity", {
    plan: { id: "ultra-20x", priceUsdMonth: 200 },
    limits: [{ title: "Weekly", percent: 0.3, resetsAt: soon(150) }],
  });
  writeData([agyUltra]);
  assert.equal(brainWorkerReason(agentOf(readData(), "antigravity")), null,
    "Antigravity Ultra with room: no worker refusal");
  const agyPro = agent("antigravity", {
    plan: { id: "pro", priceUsdMonth: 20 },
    limits: [{ title: "Weekly", percent: 0.3, resetsAt: soon(150) }],
  });
  writeData([agyPro]);
  const proWhy = brainWorkerReason(agentOf(readData(), "antigravity"));
  assert.match(proWhy, /not large enough to share/, `Pro plan refuses: ${proWhy}`);
  console.log("e2e-five-agents (c) brainWorkerReason: Ultra -> null, Pro -> refusal — ok");

  // ---- (d) a Claude Pro user is unchanged: no constanceBrain -> brain stays claude.
  writeData([agent("claude", { planDetect: { plan: "pro", known: true, why: "test" }, models: MODELS.claude })]);
  writeSettings({});
  const b = brainNow();
  assert.equal(b.id, "claude", `default brain stays claude (${JSON.stringify({ wanted: b.wanted, ok: b.ok, why: b.why, leadWhy: b.leadWhy })})`);
  assert.equal(b.ok, true);
  assert.equal(pickBrain({}).id, "claude", "a missing constanceBrain is claude");
  console.log("e2e-five-agents (d) Claude Pro user: default brain claude — ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("e2e-five-agents: tests passed");
