// constance-statusview.mjs scorecardView: agents judge() knows but the
// scorecard has never seen (no row at all) still land in `idle` with their
// judge() reason, right alongside the zero-job scorecard rows — each agent
// listed exactly once. Runs against a mktemp fake HOME + XDG_STATE_HOME; the
// real home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.idle.test.mjs: /var/tmp
// first, then /run, then ~/.cache, then os.tmpdir().
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-neverrun-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-neverrun-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
const DIR = store.dir;
const cardFile = path.join(DIR, "scorecard.json");
const dataFile = path.join(TABS, "data.json");
V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

const agent = (jobs) => ({ jobs, accepted: jobs, sentBack: 0, tokensSum: 0, tokensN: 0, msSum: 0, msN: 0, recent: [] });
const writeCard = (agents) => fs.writeFileSync(cardFile, JSON.stringify({ agents, seen: ["g1:1"] }));
const writeData = (agents) => fs.writeFileSync(dataFile, JSON.stringify({ generatedAt: Date.now(), agents }));
const scorecard = () => V.statusPayload().board.scorecard;
const byAgent = (list, id) => list.find((x) => x.agent === id);
const countOf = (list, id) => list.filter((x) => x.agent === id).length;

// data.json judges freebuff and kilo (both free-only -> judge()'s fallback
// reason) plus one entry with no id at all; "ghost" is never judged.
writeData([
  { id: "freebuff", name: "Freebuff", installed: true, signedIn: true, limits: [] },
  { id: "kilo", name: "Kilo", installed: true, signedIn: true, limits: [] },
  { name: "No Id", installed: true, signedIn: true, limits: [] },
]);
const judgedOf = (id) => V.statusPayload().agents.find((a) => a.id === id);

// devin has reviewed jobs; kilo has a zero-job scorecard row AND is judged;
// ghost has a zero-job row and was never judged; freebuff is judged but has
// no scorecard row at all.
writeCard({ devin: agent(2), kilo: agent(0), ghost: agent(0) });

let sc = scorecard();

// (1) A judged agent with no scorecard row appears in idle with its reason.
assert.ok(byAgent(sc.idle, "freebuff"), "a judged agent with no scorecard row is idle");
assert.equal(byAgent(sc.idle, "freebuff").reason, judgedOf("freebuff").reason);
assert.ok(!byAgent(sc.rows, "freebuff"), "it stays out of rows");

// (2) A zero-job scorecard row for an agent judge() never saw gets
// "no jobs yet".
assert.ok(byAgent(sc.idle, "ghost"), "an unjudged zero-job row is idle");
assert.equal(byAgent(sc.idle, "ghost").reason, "no jobs yet");

// (3) An agent with jobs is in rows and never in idle.
assert.ok(byAgent(sc.rows, "devin"), "an agent with jobs is in rows");
assert.ok(!byAgent(sc.idle, "devin"), "an agent with jobs is never idle");

// (4) A zero-job row agent that judge() also knows appears in idle exactly
// once — the scorecard row and the never-ran pass must not double-list it.
assert.equal(countOf(sc.idle, "kilo"), 1, "a judged zero-job row agent is idle exactly once");
assert.equal(byAgent(sc.idle, "kilo").reason, judgedOf("kilo").reason);

// (5) A judged entry with no id is skipped: it must not produce an idle or
// rows entry with a missing/empty agent.
assert.ok(V.statusPayload().agents.some((a) => a.id == null), "fixture really judged an id-less agent");
assert.ok(sc.idle.every((x) => x.agent != null && x.agent !== ""), "no idle entry without an agent id");
assert.ok(sc.rows.every((x) => x.agent != null && x.agent !== ""), "no rows entry without an agent id");

// (6) data.json with no usable agents list still yields a scorecard instead
// of crashing (judgeAll hands scorecardView an empty agents array).
fs.writeFileSync(dataFile, JSON.stringify({ generatedAt: Date.now(), agents: "not-an-array" }));
sc = scorecard();
assert.ok(Array.isArray(sc.rows) && Array.isArray(sc.idle), "scorecard survives a non-array agents list");
assert.ok(byAgent(sc.idle, "ghost"), "zero-job rows still show as idle without judged agents");
assert.equal(byAgent(sc.idle, "ghost").reason, "no jobs yet");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.neverrun.test.mjs: ok");
