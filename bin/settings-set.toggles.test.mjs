import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyKeyringAgent, applyKeyringLogin, applyBrainUnsandboxed, KEYRING_AGENTS, BRAIN_UNSANDBOXED_AGENTS } from "./settings-set.mjs";

// constanceKeyringAgents: opt-in list of agents whose login lives in the
// desktop keyring (copilot, cursor, antigravity).
assert.deepEqual(applyKeyringAgent({}, "copilot", "true"), { constanceKeyringAgents: ["copilot"] });
assert.deepEqual(applyKeyringAgent({ constanceKeyringAgents: ["copilot"] }, "copilot", "true"), { constanceKeyringAgents: ["copilot"] }, "on twice adds once");
assert.deepEqual(applyKeyringAgent({ constanceKeyringAgents: ["copilot", "cursor"] }, "copilot", "true"), { constanceKeyringAgents: ["copilot", "cursor"] }, "on keeps existing entries");
assert.deepEqual(applyKeyringAgent({ constanceKeyringAgents: ["copilot", "cursor"] }, "copilot", "false"), { constanceKeyringAgents: ["cursor"] }, "off removes");
assert.deepEqual(applyKeyringAgent({ constanceKeyringAgents: ["copilot"], resetSound: true }, "copilot", "false"), { resetSound: true }, "last off deletes the key, other keys kept");
assert.deepEqual(applyKeyringAgent({}, "copilot", "false"), {}, "off when never on is a no-op");
assert.deepEqual(applyKeyringAgent({ constanceKeyringAgents: "junk", resetVolume: 5 }, "antigravity", "true"), { resetVolume: 5, constanceKeyringAgents: ["antigravity"] }, "non-array list replaced");
for (const bad of [null, 5, [], "x"]) {
  assert.deepEqual(applyKeyringAgent(bad, "copilot", "true"), { constanceKeyringAgents: ["copilot"] }, `garbage current ${JSON.stringify(bad)} becomes {} plus the change`);
  assert.deepEqual(applyKeyringAgent(bad, "copilot", "false"), {}, `garbage current ${JSON.stringify(bad)} with off stays empty`);
}
assert.deepEqual(applyKeyringAgent({ resetSound: true }, " Cursor ", "true"), { resetSound: true, constanceKeyringAgents: ["cursor"] }, "agent id is trimmed and lower-cased");
for (const bad of ["grok", "claude", "devin", "", "nope"]) assert.throws(() => applyKeyringAgent({}, bad, "true"), /copilot, cursor, antigravity/, `rejects ${JSON.stringify(bad)} naming the keyring agents`);
for (const bad of ["yes", "1", "", null, 1, true]) assert.throws(() => applyKeyringAgent({}, "copilot", bad), /true or false/, `rejects on=${JSON.stringify(bad)}`);

// constanceKeyringLogin: per-agent object {agent: true}; off removes the key,
// an empty object deletes the setting.
assert.deepEqual(applyKeyringLogin({}, "copilot", "true"), { constanceKeyringLogin: { copilot: true } });
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: { copilot: true } }, "copilot", "true"), { constanceKeyringLogin: { copilot: true } }, "on twice is a no-op");
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: { copilot: true, cursor: true } }, "copilot", "false"), { constanceKeyringLogin: { cursor: true } }, "off removes one agent, keeps others");
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: { copilot: true }, resetSound: true }, "copilot", "false"), { resetSound: true }, "empty object deletes the key, other keys kept");
assert.deepEqual(applyKeyringLogin({}, "copilot", "false"), {}, "off when never on is a no-op");
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: { copilot: true }, resetVolume: 5 }, " Cursor ", "true"), { resetVolume: 5, constanceKeyringLogin: { copilot: true, cursor: true } }, "agent id trimmed, lower-cased, existing entries kept");
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: "junk", resetSound: true }, "antigravity", "true"), { resetSound: true, constanceKeyringLogin: { antigravity: true } }, "non-object existing value replaced");
assert.deepEqual(applyKeyringLogin({ constanceKeyringLogin: ["copilot"], resetVolume: 7 }, "cursor", "true"), { resetVolume: 7, constanceKeyringLogin: { cursor: true } }, "array existing value replaced");
for (const bad of [null, 5, [], "x"]) assert.deepEqual(applyKeyringLogin(bad, "copilot", "true"), { constanceKeyringLogin: { copilot: true } }, `garbage current ${JSON.stringify(bad)} becomes {} plus the change`);
for (const bad of ["grok", "claude", "devin", "", "nope"]) assert.throws(() => applyKeyringLogin({}, bad, "true"), /copilot, cursor, antigravity/, `rejects ${JSON.stringify(bad)} naming the keyring agents`);
for (const bad of ["yes", "1", "", null, 1, true]) assert.throws(() => applyKeyringLogin({}, "copilot", bad), /true or false/, `rejects on=${JSON.stringify(bad)}`);

// constanceBrainUnsandboxed: wholesale JSON array of brain ids allowed to run
// unsandboxed (grok, codex, copilot); empty array deletes the key.
assert.deepEqual(applyBrainUnsandboxed({}, '["grok","codex"]'), { constanceBrainUnsandboxed: ["grok", "codex"] });
assert.deepEqual(applyBrainUnsandboxed({ resetSound: true }, '["grok","codex"]'), { resetSound: true, constanceBrainUnsandboxed: ["grok", "codex"] }, "other keys kept");
assert.deepEqual(applyBrainUnsandboxed({}, '[" GROK ","Codex","grok"," copilot "]'), { constanceBrainUnsandboxed: ["grok", "codex", "copilot"] }, "ids trimmed, lower-cased, deduped");
assert.deepEqual(applyBrainUnsandboxed({ constanceBrainUnsandboxed: ["grok"], resetVolume: 10 }, "[]"), { resetVolume: 10 }, "'[]' deletes the key, other keys kept");
assert.deepEqual(applyBrainUnsandboxed({}, "[]"), {}, "'[]' on empty stays empty");
for (const bad of ["nope", "{}", '["claude"]', '["grok","cursor"]', "[1]", "null"]) assert.throws(() => applyBrainUnsandboxed({}, bad), /constanceBrainUnsandboxed/, `rejects ${JSON.stringify(bad)}`);

// End to end through the CLI with a fake HOME: settings.json lands under
// $HOME/.local/state/omarchy/agent-usage-tabs/.
let scratch = os.tmpdir(); try { fs.accessSync("/var/tmp", fs.constants.W_OK); scratch = "/var/tmp"; } catch {}
const home = fs.mkdtempSync(path.join(scratch, "ss-toggles-home-"));
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "settings-set.mjs");
const run = (...a) => spawnSync(process.execPath, [script, ...a], { env: { ...process.env, HOME: home, XDG_STATE_HOME: "" }, encoding: "utf8" });
const file = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs", "settings.json");
assert.equal(run("constanceKeyringAgent", "copilot", "true").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).constanceKeyringAgents, ["copilot"], "CLI writes the keyring list");
assert.equal(run("constanceKeyringAgent", "copilot", "true").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).constanceKeyringAgents, ["copilot"], "CLI on twice still one entry");
assert.equal(run("constanceKeyringAgent", "copilot", "false").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceKeyringAgents, undefined, "CLI last off deletes the key");
assert.notEqual(run("constanceKeyringAgent", "grok", "true").status, 0, "CLI rejects non-keyring agent");
assert.notEqual(run("constanceKeyringAgent", "copilot", "yes").status, 0, "CLI rejects bad boolean");
assert.equal(run("constanceBrainUnsandboxed", '[" GROK ","codex"]').status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).constanceBrainUnsandboxed, ["grok", "codex"], "CLI writes the unsandboxed list normalized");
assert.equal(run("constanceBrainUnsandboxed", "[]").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceBrainUnsandboxed, undefined, "CLI '[]' deletes the key");
fs.rmSync(home, { recursive: true });

// constanceKeyringLogin through the CLI with XDG_STATE_HOME unset, so the
// state dir comes from HOME alone.
const home2 = fs.mkdtempSync(path.join(scratch, "ss-login-home-"));
const env2 = { ...process.env, HOME: home2 };
delete env2.XDG_STATE_HOME;
const cli = (...a) => spawnSync(process.execPath, [script, ...a], { env: env2, encoding: "utf8" });
const file2 = path.join(home2, ".local", "state", "omarchy", "agent-usage-tabs", "settings.json");
assert.equal(cli("constanceKeyringLogin", "copilot", "true").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file2, "utf8")).constanceKeyringLogin, { copilot: true }, "CLI writes the keyring login object");
assert.equal(cli("constanceKeyringLogin", "copilot", "false").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file2, "utf8")).constanceKeyringLogin, undefined, "CLI last off deletes the key");
assert.notEqual(cli("constanceKeyringLogin", "grok", "true").status, 0, "CLI rejects non-keyring agent");
assert.notEqual(cli("constanceKeyringLogin", "copilot", "yes").status, 0, "CLI rejects bad boolean");
fs.rmSync(home2, { recursive: true });
console.log("tests passed");

// constanceDevinPlanQuota (Settings > Devin may use my plan quota) is a plain
// boolean toggle the panel writes through applySetting.
{
  const { applySetting, ALLOWED } = await import("./settings-set.mjs");
  assert.ok(ALLOWED.includes("constanceDevinPlanQuota"), "Devin plan-quota switch is writable from Settings");
  assert.deepEqual(applySetting({ resetSound: true }, "constanceDevinPlanQuota", "true"), { resetSound: true, constanceDevinPlanQuota: true });
  assert.deepEqual(applySetting({ constanceDevinPlanQuota: true }, "constanceDevinPlanQuota", "false"), { constanceDevinPlanQuota: false });
}
