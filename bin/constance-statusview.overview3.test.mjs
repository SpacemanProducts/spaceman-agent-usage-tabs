// constance-statusview.mjs overview: statusPayload()'s multi-instance rows.
// With a mktemp XDG_STATE_HOME, the base constance dir (A) and a constance-b
// sibling holding one running Devin copy exist, and no constance-c dir. The
// overview must list A and B only — C is skipped and its dir is never created —
// B counts 1 Devin running, and the shared metric is a number once metric.jsonl
// has today's samples, "not available" before that. Fake HOME + XDG_STATE_HOME
// only; the real home is untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then /run,
// then ~/.cache, then os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-overview3-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-overview3-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
const DIR = store.dir;   // the base constance state dir = instance A
const DIR_B = `${DIR}-b`;
const DIR_C = `${DIR}-c`;

// Instance A's dir exists already (openStore made it); B gets a jobs.json with
// one running Devin copy; C's dir is never created.
assert.ok(fs.existsSync(DIR), "base constance state dir exists");
fs.mkdirSync(DIR_B, { recursive: true });
fs.writeFileSync(path.join(DIR_B, "jobs.json"), JSON.stringify({
  goal: null,
  jobs: [{ id: 1, agent: "devin", copy: true, status: "running", dir: "/p", files: [] }],
  next: 2,
  guards: {},
}) + "\n");
assert.ok(!fs.existsSync(DIR_C), "constance-c dir absent before status");

V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

const p1 = V.statusPayload();
const ids = p1.overview.rows.map((r) => r.id);
assert.deepEqual(ids, ["A", "B"], "overview rows are A and B only — C skipped");
assert.ok(!fs.existsSync(DIR_C), "statusPayload must not create the constance-c dir");
const rowB = p1.overview.rows.find((r) => r.id === "B");
assert.equal(rowB.devinsRunning, 1, "B shows 1 Devin running");
assert.equal(p1.overview.metric, "not available", "no metric.jsonl samples -> not available");

// Two metric.jsonl samples for today (constance-devinmetric.mjs record shape):
// a minute apart, active, so today() has measurable active time and filledPct.
const now = Date.now();
const rec = (t) => ({ t, active: true, limitPaused: false, running: 8, ready: 0, inReview: 0, max: 10, cause: "empty" });
fs.writeFileSync(path.join(DIR, "metric.jsonl"), `${JSON.stringify(rec(now - 60e3))}\n${JSON.stringify(rec(now))}\n`);

const p2 = V.statusPayload();
assert.equal(typeof p2.overview.metric, "number", "today's samples -> numeric metric");
assert.equal(p2.overview.rows.length, 2, "still A and B only");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.overview3: tests passed");
