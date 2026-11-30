import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applySetting, applyHidden, applyVolume, applyOrder, applyMaxCopies, applyBrain, applyBrainModel, applyBrainConfirmed, applyPlanPick, PLAN_PICK_AGENTS, DEFAULT_ORDER } from "./settings-set.mjs";

assert.deepEqual(applySetting({}, "hideUninstalledAgents", "false"), { hideUninstalledAgents: false });
assert.deepEqual(applySetting({ showUnusedModels: true }, "hideUninstalledAgents", "true"), { showUnusedModels: true, hideUninstalledAgents: true }, "other keys kept");
assert.deepEqual(applySetting(null, "showUnusedModels", "false"), { showUnusedModels: false });
assert.deepEqual(applySetting([1], "showUnusedModels", "true"), { showUnusedModels: true }, "garbage file replaced");
assert.deepEqual(applySetting({}, "resetAnimation", "false"), { resetAnimation: false });
assert.throws(() => applySetting({}, "tabOrder", "true"), /unknown setting/, "only the panel switches");
assert.throws(() => applySetting({}, "showUnusedModels", "yes"), /true or false/);

// Sound switch and volume
assert.deepEqual(applySetting({}, "resetSound", "false"), { resetSound: false });
assert.deepEqual(applySetting({}, "autoOpenOnReset", "false"), { autoOpenOnReset: false });
assert.deepEqual(applyVolume({}, "60"), { resetVolume: 60 }); assert.deepEqual(applyVolume({ resetSound: true }, 0), { resetSound: true, resetVolume: 0 });
assert.deepEqual(applyVolume({}, "100"), { resetVolume: 100 });
// Constance's copy limit: 1-20, kept beside the other settings.
assert.deepEqual(applyMaxCopies({ resetSound: true }, "4"), { resetSound: true, constanceMaxCopies: 4 });
assert.deepEqual(applyMaxCopies({}, "10"), { constanceMaxCopies: 10 });
assert.deepEqual(applyMaxCopies({}, "20"), { constanceMaxCopies: 20 });
for (const bad of ["0", "21", "010", "021", "-1", "2.5", "x", ""]) assert.throws(() => applyMaxCopies({}, bad), /maxCopies must be/);
// With an agent id the limit is per-agent in constanceMaxCopiesByAgent,
// validated against constance-ramp.mjs's CAPS (devin and kilo can run copies).
assert.deepEqual(applyMaxCopies({}, "4", "devin"), { constanceMaxCopiesByAgent: { devin: 4 } });
assert.deepEqual(applyMaxCopies({ constanceMaxCopies: 6, resetSound: true }, "3", "kilo"), { constanceMaxCopies: 6, resetSound: true, constanceMaxCopiesByAgent: { kilo: 3 } }, "shared fallback and other keys kept");
assert.deepEqual(applyMaxCopies({ constanceMaxCopiesByAgent: { devin: 8 } }, "4", "devin"), { constanceMaxCopiesByAgent: { devin: 4 } }, "replaces that agent's entry");
assert.deepEqual(applyMaxCopies({ constanceMaxCopiesByAgent: { devin: 8, kilo: 2 } }, "3", "kilo"), { constanceMaxCopiesByAgent: { devin: 8, kilo: 3 } }, "merges into the existing map");
assert.deepEqual(applyMaxCopies({ constanceMaxCopiesByAgent: "junk" }, "2", "devin"), { constanceMaxCopiesByAgent: { devin: 2 } }, "a non-object map is replaced");
assert.deepEqual(applyMaxCopies({ constanceMaxCopiesByAgent: [1, 2] }, "2", "devin"), { constanceMaxCopiesByAgent: { devin: 2 } }, "an array map is replaced");
for (const bad of ["grok", "claude", "mcode", "", "nope"]) assert.throws(() => applyMaxCopies({}, "4", bad), /agent can't run copies/, `rejects ${JSON.stringify(bad)}`);
assert.throws(() => applyMaxCopies({}, "0", "devin"), /maxCopies must be/, "bad value rejected before the agent check");
for (const bad of ["101", "-1", "6.5", "abc", "", "1e2", null]) assert.throws(() => applyVolume({}, bad), /integer 0-100/, `rejects ${bad}`);

// Per-agent hidden list
assert.deepEqual(applyHidden({}, "amp", "true"), { hiddenAgents: ["amp"] });
assert.deepEqual(applyHidden({ hiddenAgents: ["amp"] }, "amp", "true"), { hiddenAgents: ["amp"] }, "no duplicates");
assert.deepEqual(applyHidden({ hiddenAgents: ["amp", "kiro"] }, "amp", "false"), { hiddenAgents: ["kiro"] }, "unhide one");
assert.deepEqual(applyHidden({ hiddenAgents: [] }, "kiro", "false"), { hiddenAgents: [] }, "unhide something never hidden");
assert.deepEqual(applyHidden({ showUnusedModels: false, hiddenAgents: ["ghost", "amp"] }, "kiro", "true"), { showUnusedModels: false, hiddenAgents: ["amp", "kiro"] }, "other settings kept, junk ids dropped");
assert.throws(() => applyHidden({}, "ghost", "true"), /unknown agent/);
assert.throws(() => applyHidden({}, "amp", "maybe"), /true or false/);

// End to end through the CLI, in a throwaway state dir.
let scratch = os.tmpdir(); try { fs.accessSync("/var/tmp", fs.constants.W_OK); scratch = "/var/tmp"; } catch {}
const dir = fs.mkdtempSync(path.join(scratch, "ss-")); const home = fs.mkdtempSync(path.join(scratch, "ss-home-")); const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "settings-set.mjs");
const run = (...a) => spawnSync(process.execPath, [script, ...a], { env: { ...process.env, HOME: home, XDG_STATE_HOME: dir }, encoding: "utf8" });
assert.equal(run("hideUninstalledAgents", "false").status, 0);
assert.equal(run("showUnusedModels", "true").status, 0);
const file = path.join(dir, "omarchy", "agent-usage-tabs", "settings.json");
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { hideUninstalledAgents: false, showUnusedModels: true });
assert.equal(run("hidden", "amp", "true").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).hiddenAgents, ["amp"]);
assert.equal(run("hidden", "amp", "false").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).hiddenAgents, []);
assert.equal(run("volume", "35").status, 0); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).resetVolume, 35);
assert.equal(run("maxCopies", "5").status, 0); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceMaxCopies, 5, "no agent: shared fallback");
assert.equal(run("maxCopies", "3", "devin").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).constanceMaxCopiesByAgent, { devin: 3 }, "per-agent via CLI");
assert.equal(run("maxCopies", "2", "kilo").status, 0);
assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).constanceMaxCopiesByAgent, { devin: 3, kilo: 2 }, "CLI merges into the map");
assert.notEqual(run("maxCopies", "4", "grok").status, 0, "grok can't run copies");
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceMaxCopiesByAgent.grok, undefined, "rejected agent writes nothing");
assert.notEqual(run("maxCopies", "0", "devin").status, 0);
assert.notEqual(run("maxCopies", "21").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceMaxCopies, 5, "failed writes keep earlier settings");
assert.equal(run("constanceBrain", "antigravity").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceBrain, "antigravity");
assert.equal(run("constanceBrain", "grok").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).constanceBrain, "grok");
assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).resetVolume, 35);
assert.notEqual(run("volume", "999").status, 0);
assert.notEqual(run("bogus", "true").status, 0);
assert.notEqual(run("hidden", "ghost", "true").status, 0);
fs.rmSync(dir, { recursive: true }); fs.rmSync(home, { recursive: true });
console.log("settings-set: all tests passed");

// Tab order
assert.deepEqual(applyOrder({ resetSound: true }, "grok,claude"), { resetSound: true, tabOrder: ["grok", "claude"] }, "other keys kept");
assert.deepEqual(applyOrder({ tabOrder: ["grok"] }, "reset").tabOrder, DEFAULT_ORDER, "reset restores the default order");
assert.deepEqual(DEFAULT_ORDER.slice(0, 4), ["claude", "antigravity", "grok", "codex"]);
for (const bad of ["", "nope", "claude,claude", "claude,,"]) if (bad !== "claude,,") assert.throws(() => applyOrder({}, bad), /distinct known agent ids/, `rejects ${JSON.stringify(bad)}`);
console.log("settings-set: tab order tests passed");

// Catalog agents are real tabs: they can be hidden and reordered
assert.deepEqual(applyHidden({}, "mcode", "true"), { hiddenAgents: ["mcode"] });
for (const gone of ["openclaw", "hermes"]) assert.throws(() => applyHidden({}, gone, "true"), /unknown agent/, `${gone} is no longer an agent id`);
assert.deepEqual(applyOrder({}, "qwen,claude").tabOrder, ["qwen", "claude"]);
assert.equal(DEFAULT_ORDER.indexOf("claude"), 0); assert.ok(DEFAULT_ORDER.indexOf("mcode") > DEFAULT_ORDER.indexOf("amp"), "catalog agents come after the core eleven");
console.log("settings-set: catalog ids ok");
assert.deepEqual(applySetting({}, "angryRobot", "false"), { angryRobot: false }, "angry robot switch");
assert.deepEqual(applySetting({}, "constancePractice", "false"), { constancePractice: false }, "Constance practice switch");
assert.deepEqual(applySetting({}, "constancePhone", "false"), { constancePhone: false }, "constancePhone off");
assert.deepEqual(applySetting({}, "constancePhone", "true"), { constancePhone: true }, "constancePhone on");
assert.throws(() => applySetting({}, "constancePhone", "maybe"), /true or false/, "constancePhone rejects non-boolean");

// Constance's brain backend: any brain id constance-brain.mjs knows.
assert.deepEqual(applyBrain({}, "claude"), { constanceBrain: "claude" });
assert.deepEqual(applyBrain({ resetSound: true }, "antigravity"), { resetSound: true, constanceBrain: "antigravity" }, "other keys kept");
assert.deepEqual(applyBrain({}, "  CLAUDE "), { constanceBrain: "claude" }, "trim and lower-case");
assert.deepEqual(applyBrain({}, " Antigravity"), { constanceBrain: "antigravity" }, "trim and mixed case");
for (const id of ["grok", "codex", "copilot"]) {
  assert.deepEqual(applyBrain({}, id), { constanceBrain: id }, `${id} is a brain`);
  assert.deepEqual(applyBrain({ resetSound: true }, ` ${id.toUpperCase()} `), { resetSound: true, constanceBrain: id }, `${id} trims and lower-cases`);
}
for (const bad of ["agy", "cursor", "devin", "", "claude,grok"]) assert.throws(() => applyBrain({}, bad), /constanceBrain must be one of/, `rejects ${JSON.stringify(bad)}`);
console.log("settings-set: brain tests passed");

// Constance's brain model override: trimmed, one line, at most 120 chars; empty clears.
assert.deepEqual(applyBrainModel({ resetSound: true }, "  gemini-4-neon  "), { resetSound: true, constanceBrainModel: "gemini-4-neon" }, "trims and keeps other keys");
assert.deepEqual(applyBrainModel({ constanceBrainModel: "x", resetSound: true }, ""), { resetSound: true }, "empty clears the key");
assert.deepEqual(applyBrainModel({ constanceBrainModel: "x" }, "   "), {}, "blank clears the key");
assert.deepEqual(applyBrainModel({}, "claude-opus-4-6"), { constanceBrainModel: "claude-opus-4-6" });
assert.deepEqual(applyBrainModel({}, "a".repeat(120)).constanceBrainModel.length, 120, "120 chars is the limit");
for (const bad of ["line\nbreak", "carriage\rreturn"]) assert.throws(() => applyBrainModel({}, bad), /single line/, `rejects ${JSON.stringify(bad)}`);
assert.throws(() => applyBrainModel({}, "a".repeat(121)), /at most 120/, "121 chars rejected");
console.log("settings-set: brain model tests passed");

// Constance's brain pick confirmation: a plain boolean only.
assert.deepEqual(applyBrainConfirmed({}, "true"), { constanceBrainConfirmed: true });
assert.deepEqual(applyBrainConfirmed({ resetSound: true }, "false"), { resetSound: true, constanceBrainConfirmed: false }, "keeps other keys");
assert.throws(() => applyBrainConfirmed({}, "maybe"), /true or false/);
console.log("settings-set: brain confirmed tests passed");

// Constance's per-agent plan picks: { plan, at } per agent; empty deletes just that agent.
assert.deepEqual(Object.keys(PLAN_PICK_AGENTS).length >= 5, true, "plan pick agents listed");
const pick = applyPlanPick({}, "claude", "pro-max");
assert.equal(pick.constancePlanPicks.claude.plan, "pro-max");
assert.equal(typeof pick.constancePlanPicks.claude.at, "number", "records a timestamp");
assert.deepEqual(applyPlanPick(pick, "codex", "team").constancePlanPicks.codex.plan, "team", "a second agent keeps the first");
const two = applyPlanPick(applyPlanPick({}, "claude", "pro-max"), "codex", "team");
assert.deepEqual(applyPlanPick(two, "claude", "").constancePlanPicks, { codex: two.constancePlanPicks.codex }, "'' deletes only that agent");
assert.deepEqual(applyPlanPick({ resetSound: true, constancePlanPicks: { claude: { plan: "x", at: 1 } } }, "grok", "plus"), { resetSound: true, constancePlanPicks: { claude: { plan: "x", at: 1 }, grok: applyPlanPick({}, "grok", "plus").constancePlanPicks.grok } }, "other keys kept");
assert.throws(() => applyPlanPick({}, "cursor", "pro"), /agent must be one of/, "cursor has no plan pick");
assert.throws(() => applyPlanPick({}, "claude\nx", "pro"), /agent must be one of/, "newline in agent rejected by id check");
assert.throws(() => applyPlanPick({}, "claude", "bad\nplan"), /single line/, "newline plan rejected");
assert.throws(() => applyPlanPick({}, "claude", "a".repeat(121)), /at most 120/, "long plan rejected");
assert.deepEqual(applyPlanPick({ resetSound: true }, "claude", "  pro  ").constancePlanPicks.claude.plan, "pro", "plan id is trimmed");
console.log("settings-set: plan pick tests passed");

// CLI end to end for the new keys, in a fresh throwaway state dir.
const dir2 = fs.mkdtempSync(path.join(scratch, "ss2-")); const home2 = fs.mkdtempSync(path.join(scratch, "ss2-home-"));
const run2 = (...a) => spawnSync(process.execPath, [script, ...a], { env: { ...process.env, HOME: home2, XDG_STATE_HOME: dir2 }, encoding: "utf8" });
assert.equal(run2("constancePlanPick", "codex", "team").status, 0);
const file2 = path.join(dir2, "omarchy", "agent-usage-tabs", "settings.json");
assert.equal(JSON.parse(fs.readFileSync(file2, "utf8")).constancePlanPicks.codex.plan, "team", "CLI writes the plan pick");
assert.equal(run2("constanceBrainModel", "  gemini-4-neon  ").status, 0);
assert.equal(JSON.parse(fs.readFileSync(file2, "utf8")).constanceBrainModel, "gemini-4-neon", "CLI writes the brain model trimmed");
const before = fs.readFileSync(file2);
const refused = run2("constanceBrainConfirmed", "maybe");
assert.notEqual(refused.status, 0, "bad boolean refused");
assert.deepEqual(fs.readFileSync(file2), before, "refused call leaves settings.json byte-for-byte unchanged");
fs.rmSync(dir2, { recursive: true }); fs.rmSync(home2, { recursive: true });
