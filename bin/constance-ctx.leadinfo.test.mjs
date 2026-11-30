// Item 5: a Claude lead never shows a bare "unknown" model: leadInfo names the goal model
// Claude Code runs and says why there is no live list.
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-leadinfo-"));
process.env.HOME = home; process.env.XDG_STATE_HOME = path.join(home, "state");
const ctx = await import("./constance-ctx.mjs");
const tabs = ctx.STATE;
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constanceBrain: "claude", constanceBrainConfirmed: true }));
const info = ctx.leadInfo({ agents: [{ id: "claude", installed: true, signedIn: true, limits: [] }] });
assert.equal(typeof info.model.id, "string");
assert.ok(info.model.id.length > 0, "a Claude lead names its goal model");
assert.match(info.model.why, /no live model list/);
assert.deepEqual(info.options, []);
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-ctx.leadinfo: ok");
