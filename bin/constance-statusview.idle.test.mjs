// constance-statusview.mjs scorecardView: statusPayload().board.scorecard keeps
// only agents with reviewed jobs in `rows`; zero-job agents move to `idle`
// with the judge() reason they sat out ("no jobs yet" when data.json never
// judged them). Runs against a mktemp fake HOME + XDG_STATE_HOME; the real
// home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.test.mjs: /var/tmp first,
// then /run, then ~/.cache, then os.tmpdir().
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-idle-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-idle-"));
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
V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

const agent = (jobs) => ({ jobs, accepted: jobs, sentBack: 0, tokensSum: 0, tokensN: 0, msSum: 0, msN: 0, recent: [] });
const writeCard = (agents) => fs.writeFileSync(cardFile, JSON.stringify({ agents, seen: ["g1:1"] }));
const writeData = (agents) => fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));
const scorecard = () => V.statusPayload().board.scorecard;
const byAgent = (list, id) => list.find((x) => x.agent === id);

// data.json judges freebuff and kilo on a fresh reading; "ghost" is never in it.
writeData([
  { id: "freebuff", name: "Freebuff", installed: true, signedIn: true, limits: [] },
  { id: "kilo", name: "Kilo", installed: true, signedIn: true, limits: [] },
]);

// One agent with reviewed jobs, the seeded zero-job pair, and one agent
// data.json never judged.
writeCard({ devin: agent(2), kilo: agent(0), freebuff: agent(0), ghost: agent(0) });

let sc = scorecard();
assert.ok(byAgent(sc.rows, "devin"), "an agent with jobs is in rows");
assert.ok(!byAgent(sc.rows, "kilo") && !byAgent(sc.rows, "freebuff") && !byAgent(sc.rows, "ghost"),
  "zero-job agents stay out of rows");
assert.ok(byAgent(sc.idle, "kilo") && byAgent(sc.idle, "freebuff"), "zero-job agents are idle");
assert.ok(!byAgent(sc.idle, "devin"), "an agent with jobs is never idle");

// An idle agent judge() knows carries that agent's own reason; an agent
// data.json never judged gets "no jobs yet".
const judgedOf = (id) => V.statusPayload().agents.find((a) => a.id === id);
assert.equal(byAgent(sc.idle, "freebuff").reason, judgedOf("freebuff").reason);
assert.equal(byAgent(sc.idle, "kilo").reason, judgedOf("kilo").reason);
assert.equal(byAgent(sc.idle, "ghost").reason, "no jobs yet");

// No agent has run: only zero-job rows on the card -> rows empty, idle not.
writeCard({ kilo: agent(0), freebuff: agent(0) });
sc = scorecard();
assert.equal(sc.rows.length, 0, "no jobs anywhere -> no rows");
assert.ok(sc.idle.length > 0, "zero-job agents still show as idle");
assert.ok(byAgent(sc.idle, "kilo") && byAgent(sc.idle, "freebuff"));

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.idle: tests passed");
