// constance-brain.lean.test.mjs — job 1446: lead step sessions and Opus takeovers
// must not load claude.ai account connectors (Gmail, Calendar, Drive, Claude Docs),
// which --strict-mcp-config alone doesn't drop. brainEnv (constance-takeover.mjs)
// sets ENABLE_CLAUDEAI_MCP_SERVERS=false for claude spawns; the takeover argv gets
// the same lean MCP flags the lead's steps use, minus the --tools trim.
import assert from "node:assert/strict";
import fs from "node:fs";
import { brainEnv, opusCommand } from "./constance-takeover.mjs";

// brainEnv: claude gets the connectors off; every other brain is untouched.
{
  const env = { HOME: "/h", PATH: "/bin" };
  const out = brainEnv("claude", env);
  assert.equal(out.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  assert.equal(out.HOME, "/h");
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, undefined, "input env is not mutated");
  assert.notEqual(out, env, "a copy is returned");
}
for (const cmd of ["agy", "codex", "copilot", "grok", ""]) {
  const env = { HOME: "/h" };
  const out = brainEnv(cmd, env);
  assert.equal(out.ENABLE_CLAUDEAI_MCP_SERVERS, undefined, `${cmd || "(empty)"} gets no claude env`);
  assert.deepEqual(out, env);
}
assert.equal(brainEnv("claude").ENABLE_CLAUDEAI_MCP_SERVERS, "false", "env defaults to {}");

// Takeover argv: lean MCP flags, and no --tools (Opus keeps her full tool set).
{
  const [cli, ...args] = opusCommand("do it");
  assert.equal(cli, "claude");
  for (const flag of ["--strict-mcp-config", "--disable-slash-commands"]) {
    assert.ok(args.includes(flag), `takeover argv has ${flag}`);
  }
  const i = args.indexOf("--mcp-config");
  assert.ok(i >= 0 && args[i + 1] === '{"mcpServers":{}}', "takeover argv has an empty --mcp-config");
  assert.ok(!args.includes("--tools"), "takeover keeps the full tool set");
  assert.equal(args.at(-1), "do it", "the prompt stays the last argument");
}

// The lead's step spawn goes through brainEnv so claude steps get the same env.
const driver = fs.readFileSync(new URL("./constance-driverloop.mjs", import.meta.url), "utf8");
assert.ok(driver.includes("env: brainEnv(cmd, ENV)"), "driverloop spawns the brain with brainEnv(cmd, ENV)");
assert.ok(driver.includes('from "./constance-takeover.mjs"'), "driverloop imports brainEnv");

console.log("constance-brain.lean.test.mjs ok");
