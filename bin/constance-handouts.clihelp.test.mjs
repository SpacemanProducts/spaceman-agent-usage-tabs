// Item 4: a practice handoff appends the agent's own CLI flags from
// <project>/.constance/cli-help.txt. Another agent's section stays out, and
// a missing file adds no block. Fake home matches
// constance-handouts.devinmodel.test.mjs; practice is on so nothing launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "constance-clihelp-"));
process.env.HOME = scratch;
process.env.XDG_STATE_HOME = path.join(scratch, ".local/state");
process.env.XDG_CONFIG_HOME = path.join(scratch, ".config");
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
delete process.env.CONSTANCE_INSTANCE;

// Every git child this test starts uses the scratch home and no real gitconfig.
const gitEnv = {
  ...process.env,
  HOME: scratch,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "t@t",
};

const tabs = path.join(scratch, ".local/state", "omarchy", "agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: true, constanceDevinPlanQuota: true,
}));
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({
  generatedAt: Date.now(),
  agents: [{ id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] }],
}));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

const repo = path.join(scratch, "proj");
fs.mkdirSync(repo, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: gitEnv });
git("init", "-q");
git("config", "user.email", "t@t");
git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "src.txt"), "x\n");
git("add", "src.txt");
git("commit", "-qm", "init");

const helpFile = path.join(repo, ".constance", "cli-help.txt");
const OPTION = "  --model <m>  pick a model";
const GROK_LINE = "  --effort high  grok-only-zz9-flag";
const BLOCK = "Your CLI's flags (from .constance/cli-help.txt, the installed truth):";

try {
  const { handOut } = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  store.update((s) => {
    s.goal = { id: "g1", dir: repo, text: "probe cli help", status: "running", startedAt: Date.now() };
  });

  fs.mkdirSync(path.dirname(helpFile), { recursive: true });
  fs.writeFileSync(helpFile, `=== devin --help\n${OPTION}\n=== grok --help\n${GROK_LINE}\n`);

  const withHelp = handOut({ agent: "devin", task: "use the installed flags", files: ["src.txt"] });
  assert.equal(withHelp.practice, true, "practice mode launches nothing");
  assert.equal(withHelp.job.agent, "devin");
  const prompt = withHelp.job.prompt;
  assert.equal(typeof prompt, "string");
  assert.ok(prompt.includes("Your CLI's flags"), "devin prompt names the CLI flags block");
  assert.ok(prompt.includes(BLOCK), "the block cites .constance/cli-help.txt");
  assert.ok(prompt.includes(OPTION), "devin prompt contains the devin option line");
  assert.ok(prompt.includes("=== devin --help"), "the devin section heading is included");
  assert.ok(!prompt.includes("=== grok --help"), "a grok --help heading never appears in a devin prompt");
  assert.ok(!prompt.includes(GROK_LINE), "a grok --help section's lines never appear in a devin prompt");

  fs.rmSync(helpFile);
  const without = handOut({ agent: "devin", task: "no help file", files: ["other.txt"] });
  assert.equal(without.practice, true);
  assert.ok(!without.job.prompt.includes("Your CLI's flags"), "without cli-help.txt there is no flags block");
  assert.ok(!without.job.prompt.includes(BLOCK));
  assert.ok(!without.job.prompt.includes(OPTION));
  assert.ok(!without.job.prompt.includes(GROK_LINE));
  assert.ok(!without.job.prompt.includes("=== grok --help"));
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}

console.log("constance-handouts.clihelp: tests passed");
