// constance-statusview.mjs: the status/board view split out of constance.mjs.
// Covers the exports that can run on fixture state: statusPayload()/status()
// with bound hooks, keepTokens/tokensView, weekBoard, leverageView, wallJson,
// sampleCopiesRunning and ratioReportFor — plus malformed input. Everything
// runs against a mktemp fake HOME + XDG_STATE_HOME; the real home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then /run,
// then ~/.cache, then os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

const V = await import("./constance-statusview.mjs");
const { copiesFor } = await import("./constance-ramp.mjs");
const { store, readData } = await import("./constance-ctx.mjs");
const DIR = store.dir;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const writeData = (agents) => fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));
writeData([]);

// ---- statusPayload/status with bound hooks, empty state
V.bindStatusDeps({ sweep() { this.swept = (this.swept || 0) + 1; }, fillSlots() {}, copiesView: () => ({ fake: true }) });
const p = V.statusPayload();
for (const k of ["goal", "board", "progress", "tokens", "jobs", "agents", "pace", "brain", "leverage", "milk", "practice", "guards", "copies", "queue", "signals", "log"])
  assert.ok(k in p, `statusPayload missing ${k}`);
assert.equal(p.goal, null);
assert.equal(p.jobs.length, 0);
assert.equal(p.practice, false, "no settings.json -> practice off (default since job 921)");
assert.equal(p.brain.id, "claude");
assert.equal(p.copies.fake, true, "copiesView hook is used");
assert.equal(p.board.week, null, "no weekly reading -> null week");
assert.equal(typeof p.milk.stepName, "string");
assert.equal(p.milk.steps.length, 5);
assert.equal(V.lastProgressArgs, null, "no goal -> no progress args");
assert.ok(p.tokens.line.includes("Today"));

// overview (constance-overview.mjs): present, and built even when the instance
// has no goal/jobs and copiesView isn't an array (no per-agent pool data).
assert.ok("overview" in p, "statusPayload missing overview");
assert.equal(p.overview.rows.length, 1, "one instance row");
assert.equal(p.overview.rows[0].state, "idle", "no goal -> idle row");
assert.equal(p.overview.rows[0].devinsRunning, 0);
assert.equal(p.overview.poolMax, copiesFor("devin"), "non-array copies -> default devin pool limit");
assert.equal(p.overview.totalRunning, 0);
assert.equal(p.overview.metric, "not available", "metricToday null -> not available");

// status() prints the same payload as JSON on stdout.
{
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => { writes.push(String(s)); return true; };
  try { V.status(); } finally { process.stdout.write = orig; }
  const parsed = JSON.parse(writes.join(""));
  assert.equal(parsed.goal, null);
  assert.equal(parsed.practice, false);
  assert.ok("overview" in parsed, "status() JSON carries overview");
}
assert.equal(V.SAMPLE_GAP_MS, 60000);

// ---- keepTokens on an empty/malformed job file
assert.deepEqual(V.keepTokens(), [], "no records -> []");
fs.writeFileSync(store.file, JSON.stringify({ goal: "junk", jobs: [null, 42, { id: 1, agent: "devin", status: "accepted", tokens: { n: 7 } }], next: "x" }));
assert.doesNotThrow(() => V.keepTokens());
const s2 = store.read();
assert.equal(s2.jobs.length, 1, "cleanState drops non-object jobs");
assert.equal(s2.goal, null, "non-object goal reads as null");

// ---- tokensView
const jobs = [
  { id: 1, agent: "devin", dir: "/p", goal: 7, status: "running", startedAt: Date.now() - 60e3 },
  { id: 2, agent: "grok", dir: "/p", goal: 7, status: "finished", startedAt: Date.now() - 60e3, finishedAt: Date.now() - 30e3, tokens: { n: 5000 } },
];
const records = [{ agent: "devin", folder: "/p", start: Date.now() - 50e3, amount: 12000, unit: "tokens", session: "s1" }];
const d = { agents: [{ id: "devin", name: "Devin" }, { id: "grok", name: "Grok" }] };
const tv = V.tokensView({ goal: { id: 7 }, jobs, guards: {} }, d, records);
assert.equal(tv.goal.total, 17000, "live devin session + kept grok count");
assert.equal(tv.workers.length, 1);
assert.equal(tv.workers[0].name, "Devin");
assert.equal(tv.workers[0].tokens, 12000);
assert.ok(tv.line.includes("This goal"));
const tvEmpty = V.tokensView({ goal: null, jobs: [], guards: {} }, {}, []);
assert.equal(tvEmpty.goal, null);
assert.equal(tvEmpty.workers.length, 0);
assert.ok(tvEmpty.line.includes("Today 0"));

// ---- weekBoard: null without a weekly meter, object with one; state persisted
assert.equal(V.weekBoard({ jobs: [], goal: null }, {}), null, "no agents -> no weekly");
writeData([{ id: "claude", installed: true, signedIn: true, limits: [
  { title: "Session", percent: 0.1, resetsAt: iso(4 * 3600e3) },
  { title: "Weekly", percent: 0.3, resetsAt: iso(4 * 86400e3) }] }]);
const w = V.weekBoard({ jobs: [], goal: null }, readData());
assert.ok(w && typeof w === "object");
assert.equal(typeof w.pace, "string");
assert.ok(!("state" in w), "drift state stays internal");
assert.ok(fs.existsSync(path.join(DIR, "week-state.json")), "drift state persisted");
assert.equal(V.weekBoard({ jobs: [], goal: null }, { agents: "junk" }), null, "junk agents -> null");

// ---- leverageView: samples file in her state dir drive spentPct
const levFile = path.join(DIR, "leverage.jsonl");
fs.writeFileSync(levFile, `${JSON.stringify({ at: 1, used: 0.1 })}\n${JSON.stringify({ at: 2, used: 0.3 })}\n`);
const l = V.leverageView({ jobs: [], goal: null }, 1e6);
assert.equal(l.spentPct, 20);
assert.equal(l.perPct, 50000);
assert.equal(V.leverageView({ jobs: [], goal: { startedAt: 1e12 } }, 1e6).perPct, null, "samples before goal start don't count");
assert.equal(V.leverageView({ jobs: [], goal: null }, "junk").label, "no worker tokens to measure yet");
assert.equal(V.leverageView({ jobs: [], goal: null }, null).perPct, null);

// ---- wallJson
assert.equal(V.wallJson(), null, "no wall.json -> null");
fs.writeFileSync(path.join(DIR, "wall.json"), "{broken");
assert.equal(V.wallJson(), null, "corrupt wall.json -> null");
fs.writeFileSync(path.join(DIR, "wall.json"), JSON.stringify({ agent: "claude", resetAt: "2026-01-01T00:00:00Z" }));
assert.equal(V.wallJson().agent, "claude");

// ---- sampleCopiesRunning: appends one sample, trims to 4000 lines
const ratioFile = path.join(DIR, "ratio-samples.jsonl");
fs.writeFileSync(ratioFile, Array.from({ length: 4000 }, (_, i) => JSON.stringify({ at: i, copiesRunning: 0 })).join("\n") + "\n");
V.sampleCopiesRunning();
const lines = fs.readFileSync(ratioFile, "utf8").trim().split("\n");
assert.equal(lines.length, 4000, "trimmed back to 4000");
assert.equal(JSON.parse(lines.at(-1)).copiesRunning, 0);
assert.ok(Number(JSON.parse(lines.at(-1)).at) > 0);

// ---- ratioReportFor: writes a kind:'ratio' row to history.jsonl, survives junk
const g = { id: 7, title: "goal", dir: "/p", startedAt: Date.now() - 1000 };
assert.doesNotThrow(() => V.ratioReportFor(g));
assert.doesNotThrow(() => V.ratioReportFor({}), "empty goal object doesn't throw");
const hist = fs.readFileSync(path.join(DIR, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.ok(hist.some((r) => r.kind === "ratio"), "report appended to history.jsonl");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview: tests passed");
