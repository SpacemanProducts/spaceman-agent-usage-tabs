// routeFor passes the job kind (routine|hard) to the router (item 6): hard work can reach the hard model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-routekind-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");
process.env.XDG_CONFIG_HOME = path.join(home, "config");
fs.mkdirSync(path.join(home, "state", "omarchy", "agent-usage-tabs"), { recursive: true });
const { routeFor, ROUTE_KINDS } = await import("./constance-handouts.mjs");
assert.deepEqual(ROUTE_KINDS, ["routine", "hard"]);
assert.equal(routeFor("devin", ["a.mjs"]).kind, "routine");
assert.equal(routeFor("devin", ["a.mjs"], "hard").kind, "hard");
for (const bad of ["plan", "review", "", undefined, 7]) assert.equal(routeFor("devin", [], bad).kind, "routine", String(bad));
const h = routeFor("devin", [], "hard");
if (h.route && h.route.why) assert.match(h.route.why, /hard|no lead|unknown|no reading/i, h.route.why);
// the source wires --kind into delegate and stores routeKind on the job
const src = fs.readFileSync(new URL("./constance-handouts.mjs", import.meta.url), "utf8");
assert.match(src, /arg\("--kind"\)/);
assert.match(src, /routeFor\(agent, files, kind\)/);
assert.match(src, /j\.routeKind = routing\.kind/);
assert.match(src, /routeJob\(\{ kind, files \}/);
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-handouts.routekind: ok");
