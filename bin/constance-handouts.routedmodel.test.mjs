// launchModelFor: the routed or explicit model reaches the job (P13, item 6).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-routedmodel-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");
process.env.XDG_CONFIG_HOME = path.join(home, "config");
const { launchModelFor } = await import("./constance-handouts.mjs");
const live = () => "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\nclaude-sonnet-5-5\tClaude Sonnet 5.5\n";

// a route for this agent with a live model is launched on that model
let r = launchModelFor("antigravity", "", { agent: "antigravity", model: "Claude Sonnet 5.5" }, live);
assert.equal(r.model, "claude-sonnet-5-5");
assert.match(r.note, /routed model claude-sonnet-5-5/);
// an explicit --model wins over the route
r = launchModelFor("antigravity", "gemini-4-hydrogen-high", { agent: "antigravity", model: "Claude Sonnet 5.5" }, live);
assert.equal(r.model, "gemini-4-hydrogen-high");
assert.equal(r.note, "");
// a route that names another agent is ignored
r = launchModelFor("antigravity", "", { agent: "devin", model: "Claude Sonnet 5.5" }, live);
assert.deepEqual(r, { model: "", note: "" });
// a routed model the live list lacks is dropped with a note, never a refusal
r = launchModelFor("antigravity", "", { agent: "antigravity", model: "Gemini 4 Argon" }, live);
assert.equal(r.model, "");
assert.match(r.note, /not in agy's live list.*agy default used/);
// no live list at all: dropped with a note, the reader may even throw
r = launchModelFor("antigravity", "", { agent: "antigravity", model: "Claude Sonnet 5.5" }, () => { throw new Error("no file"); });
assert.equal(r.model, "");
// an explicit unknown name is an error the lead sees
assert.throws(() => launchModelFor("antigravity", "gpt-9", null, live), /not in agy's live model list/);
// other agents keep their default; a requested model is noted, not applied
r = launchModelFor("codex", "gpt-6.2-astra", null, live);
assert.equal(r.model, "");
assert.match(r.note, /codex launches on its own default/);
assert.deepEqual(launchModelFor("devin", "", null, live), { model: "", note: "" });
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-handouts.routedmodel: ok");
