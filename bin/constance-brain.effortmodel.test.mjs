// constance-brain antigravity effort + live-model check: brainCommand's agy branch
// defaults to --effort high, honors a valid effort (option or settings, case-
// insensitive), omits the flag on a bogus one, and gates --model against the
// collector's cached live-models.json — an unlisted model is dropped with
// modelDropped, an id or exact display name launches as its id, and with no
// cache the model passes through unchecked. Claude's branch never reads the file.
// HOME/XDG_STATE_HOME point at mkdtemp scratch dirs set before the dynamic
// import; both are removed at exit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-brain-effortmodel-home-"));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "constance-brain-effortmodel-state-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.on("exit", () => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(state, { recursive: true, force: true });
});

const { brainCommand } = await import("./constance-brain.mjs");

const tabsDir = path.join(state, "omarchy", "agent-usage-tabs");
const liveFile = path.join(tabsDir, "live-models.json");
const writeLive = (obj) => {
  fs.mkdirSync(tabsDir, { recursive: true });
  fs.writeFileSync(liveFile, JSON.stringify(obj));
};

const agy = (extra = {}) => brainCommand({ brain: "antigravity", role: "R", prompt: "P", ...extra });
const pair = (args, flag) => args.indexOf(flag);

// --effort: default high; explicit valid level wins (lowercased); bogus omits it.
{
  const r = agy();
  const i = pair(r.args, "--effort");
  assert.ok(i >= 0 && r.args[i + 1] === "high", "no effort -> --effort high");
}
{
  const r = agy({ effort: "bogus" });
  assert.equal(pair(r.args, "--effort"), -1, "effort 'bogus' -> no --effort");
}
{
  const r = agy({ effort: "LOW" });
  const i = pair(r.args, "--effort");
  assert.ok(i >= 0 && r.args[i + 1] === "low", "effort 'LOW' -> --effort low");
}
{
  const r = agy({ settings: { constanceBrainEffort: "medium" } });
  const i = pair(r.args, "--effort");
  assert.ok(i >= 0 && r.args[i + 1] === "medium", "settings.constanceBrainEffort 'medium' -> --effort medium");
}
// An explicit effort option beats the settings value.
{
  const r = agy({ effort: "xhigh", settings: { constanceBrainEffort: "low" } });
  const i = pair(r.args, "--effort");
  assert.ok(i >= 0 && r.args[i + 1] === "xhigh", "the effort option wins over settings");
}

// --model with no live-models.json: kept exactly as given, no modelDropped.
assert.equal(fs.existsSync(liveFile), false, "scratch state has no live-models.json yet");
{
  const r = agy({ model: "some-model" });
  const i = pair(r.args, "--model");
  assert.ok(i >= 0 && r.args[i + 1] === "some-model", "no cache -> --model passes through");
  assert.equal(r.modelDropped, undefined, "no cache -> no modelDropped");
}

// With a cached live list: id and exact display name both launch as the id.
writeLive({ antigravity: { models: [{ id: "gemini-x", name: "Gemini X" }] } });
{
  const r = agy({ model: "gemini-x" });
  const i = pair(r.args, "--model");
  assert.ok(i >= 0 && r.args[i + 1] === "gemini-x", "cached id -> --model gemini-x");
  assert.equal(r.modelDropped, undefined);
}
{
  const r = agy({ model: "Gemini X" });
  const i = pair(r.args, "--model");
  assert.ok(i >= 0 && r.args[i + 1] === "gemini-x",
    "checkModel matches the display name -> launches as the id");
  assert.equal(r.modelDropped, undefined);
}
{
  const r = agy({ model: "nope" });
  assert.equal(pair(r.args, "--model"), -1, "unlisted model -> no --model");
  assert.equal(typeof r.modelDropped, "string");
  assert.ok(r.modelDropped.length > 0, "modelDropped carries the reason");
}

// Claude's brain never consults the cache: the same unlisted model passes through.
{
  const r = brainCommand({ brain: "claude", model: "nope", role: "R", prompt: "P", session: "s1" });
  const i = pair(r.args, "--model");
  assert.ok(i >= 0 && r.args[i + 1] === "nope", "claude keeps --model as given");
  assert.equal(r.modelDropped, undefined, "claude never reports modelDropped");
  assert.equal(r.cmd, "claude");
}

// Other brains are untouched too: grok passes its model flag straight through.
{
  const r = brainCommand({ brain: "grok", model: "nope", role: "R", prompt: "P" });
  assert.deepEqual(r.args.slice(-4), ["-m", "nope", "-p", "R\n\nP"]);
  assert.equal(r.modelDropped, undefined);
}

console.log("constance-brain.effortmodel.test.mjs: all assertions passed");
