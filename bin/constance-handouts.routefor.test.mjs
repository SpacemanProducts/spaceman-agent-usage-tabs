// routeFor: plan-aware routing advice on every handoff path (item 6, queue 867).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-routefor-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");
process.env.XDG_CONFIG_HOME = path.join(home, "config");
const { routeFor } = await import("./constance-handouts.mjs");
const state = path.join(home, "state", "omarchy", "agent-usage-tabs");
fs.mkdirSync(state, { recursive: true });

// no live-models.json: advice still comes back, says the list is unreadable, never throws
let r = routeFor("devin", ["a.mjs"]);
assert.ok(typeof r.why === "string" && r.why.startsWith("Went to devin") || r.why.startsWith("unknown:"), r.why);
if (r.route) assert.match(r.why, /live list unreadable/);

// a readable live list: no unreadable note, route shape kept
fs.writeFileSync(path.join(state, "live-models.json"), JSON.stringify({
  devin: { at: 1, models: [{ id: "swe-2-1", name: "SWE-2.1" }] },
  antigravity: { at: 1, models: [{ id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen" }] },
}));
r = routeFor("devin", ["a.mjs"]);
assert.doesNotMatch(r.why, /live list unreadable/);
if (r.route) { for (const k of ["agent", "model", "pool", "why"]) assert.ok(k in r.route, k); }

// a corrupt live list is a note, not a crash
fs.writeFileSync(path.join(state, "live-models.json"), "{not json");
r = routeFor("devin", []);
assert.ok(typeof r.why === "string");
if (r.route) assert.match(r.why, /live list unreadable/);

// the routing advice never names a different agent as who got the job
assert.match(routeFor("codex", []).why, /^(Went to codex|unknown:)/);
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-handouts.routefor: ok");
