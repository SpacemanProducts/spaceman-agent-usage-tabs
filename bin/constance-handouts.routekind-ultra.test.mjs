// constance-handouts.routekind-ultra.test.mjs — item 6 end to end through the
// REAL `constance.mjs delegate` command, not just routeJob(): a fake
// Antigravity Ultra lead (the same plan-detection fixture as
// e2e-ultra-user.test.mjs — agy.mjs's tierOf "Ultra" plus parseQuota bars,
// detected and picked through the real detectPlan/applyPick) routes
// `--kind hard` to the catalog's hard model and `--kind routine` to its
// routine pick. The job itself records route/routeWhy/routeKind.
//
// Practice mode is on, so handOut() births each job finished and nothing
// launches: no agent CLI, no sandbox, no network — which is also why the
// scratch world can live under os.tmpdir() (makeWorld's /var/tmp preference
// exists for sandboxed launches this test never makes). The fake HOME and
// state dir mean the real home is never touched.
//
// One fixture note: routeFor() hands routeJob one pool row per limit, keyed
// by the limit's TITLE, and the catalog's pool ids are "claude-gpt"/"gemini".
// Real agy bars are titled "Claude/GPT Weekly" etc., which never equal those
// ids; the fixture titles its bars with the pool ids so the lead's own pools
// are what routeJob paces on (that title/id mismatch in production data is
// called out in the job report).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { detectPlan, applyPick } from "./plan-detect.mjs";
import { parseQuota } from "./agy-quota.mjs";
import { loadCatalog } from "./model-catalog.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-routekind-ultra-"));
const home = path.join(root, "home");
const state = path.join(root, "state");
const tabs = path.join(state, "omarchy", "agent-usage-tabs");
const repo = path.join(root, "repo");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(tabs, { recursive: true });
fs.mkdirSync(repo, { recursive: true });
execFileSync("git", ["-C", repo, "init", "-q"]);
execFileSync("git", ["-C", repo, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
execFileSync("git", ["-C", repo, "add", "a.txt"]);
execFileSync("git", ["-C", repo, "commit", "-qm", "init"]);

const env = {
  ...process.env,
  HOME: home,
  XDG_STATE_HOME: state,
  XDG_CONFIG_HOME: path.join(home, "config"),
};
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: "utf8" });

const CATALOG = loadCatalog();
assert.equal(CATALOG.error, undefined, `model catalog loads: ${CATALOG.error}`);
const agyCat = CATALOG.agents.antigravity;
assert.ok(agyCat, "catalog has an antigravity entry");

const H = 3600e3;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();

// The catalog is data, not code: the routine expectation is the catalog's
// routine preference (Gemini 4 Hydrogen today), resolved exactly like
// e2e-plan-route.test.mjs does — never hardcoded. Hard is pinned by the task
// to "Claude Sonnet 5.5"; the catalog must agree.
const routinePref = agyCat.preference.routine;
const ROUTINE_MODEL = routinePref.includes("Gemini 4 Hydrogen") ? "Gemini 4 Hydrogen" : routinePref[0];
const HARD_MODEL = "Claude Sonnet 5.5";
assert.ok(agyCat.preference.hard.includes(HARD_MODEL), `catalog hard preference names ${HARD_MODEL}`);
const poolOf = (name) => {
  const m = (agyCat.models || []).find((x) => x && x.name === name);
  assert.ok(m && m.pool, `catalog model ${name} has a pool`);
  return m.pool;
};

// Every catalog model live, as {id, name} pairs — the same list feeds
// live-models.json (routeFor's live check + agyModelsText for checkModel)
// and the data.json record's models (brainTop's lead pick).
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const liveModels = (agyCat.models || []).flatMap((m) => {
  if (!m || typeof m.name !== "string" || !m.name.trim()) return [];
  const ids = Array.isArray(m.ids) && m.ids.length ? m.ids : [slug(m.name)];
  return ids.map((id) => ({ id, name: m.name }));
});
assert.ok(liveModels.some((m) => m.name === HARD_MODEL) && liveModels.some((m) => m.name === ROUTINE_MODEL),
  "the live list carries both routed models");

// The Ultra detection fixture, verbatim in shape from e2e-ultra-user.test.mjs:
// agy.mjs tierOf reports the bare "Ultra" and parseQuota turns the quota
// reply into bars; detectPlan honestly cannot tell 5x from 20x until the
// owner's pick lands through applyPick.
const quotaFixture = {
  groups: [
    { displayName: "Claude and GPT models", buckets: [
      { window: "5h", bucketId: "3p-5h", remainingFraction: 0.7, resetTime: iso(NOW + 5 * H) },
      { window: "weekly", bucketId: "3p-weekly", remainingFraction: 0.6, resetTime: iso(NOW + 72 * H) },
    ] },
    { displayName: "Gemini models", buckets: [
      { window: "5h", bucketId: "gemini-5h", remainingFraction: 0.9, resetTime: iso(NOW + 5 * H) },
      { window: "weekly", bucketId: "gemini-weekly", remainingFraction: 0.5, resetTime: iso(NOW + 72 * H) },
    ] },
  ],
};
const detected = detectPlan("antigravity", { plan: "Ultra", limits: parseQuota(quotaFixture) }, CATALOG);
assert.equal(detected.plan, null, "bare Ultra is honestly ambiguous");
assert.deepEqual(detected.candidates, ["google-ai-ultra-5x", "google-ai-ultra-20x"]);
const picked = applyPick(detected, { antigravity: { plan: "google-ai-ultra-20x", at: NOW } });
assert.equal(picked.plan, "google-ai-ultra-20x", "the owner's Ultra pick lands");
const planEntry = (agyCat.plans || []).find((p) => p && p.id === picked.plan);
assert.ok(planEntry && planEntry.priceUsdMonth >= 100, "the picked plan is a large plan");

// data.json: the antigravity record routeFor reads. `plan` is the picked plan
// as an object (routeFor requires planIsLarge on it); `planDetect` keeps the
// collector's detection shape for realism. Limits are titled with the
// catalog's pool ids — see the header note — and every window sits under the
// worker reserve so both pools are usable.
const agyRecord = {
  id: "antigravity", name: "Antigravity", installed: true, signedIn: true,
  plan: { id: picked.plan, name: picked.name, priceUsdMonth: planEntry.priceUsdMonth, windows: detected.windows },
  planDetect: {
    plan: picked.plan, name: picked.name, known: picked.known === true,
    candidates: picked.candidates, pickedByYou: picked.pickedByYou === true,
    why: picked.why || "", checkedAt: iso(NOW),
  },
  limits: [
    { title: "claude-gpt", window: "5h", percent: 0.30, resetsAt: iso(NOW + 5 * H) },
    { title: "claude-gpt", window: "weekly", percent: 0.45, resetsAt: iso(NOW + 72 * H) },
    { title: "gemini", window: "weekly", percent: 0.50, resetsAt: iso(NOW + 72 * H) },
  ],
  models: liveModels,
};
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [agyRecord] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  antigravity: { at: NOW, models: liveModels },
}));
// Practice mode: delegate records the handoff and launches nothing. The brain
// is pinned to antigravity (the owner pick), which needs the keyring opt-in —
// both are what a real Ultra user's settings carry.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: true,
  constanceFirstRunDone: true,
  constanceBrain: "antigravity",
  constanceKeyringAgents: ["antigravity"],
}));
// A running goal, so handOut() has somewhere to put the job. No driver: in
// practice mode nothing waits on one.
const constanceDir = path.join(tabs, "constance");
fs.mkdirSync(constanceDir, { recursive: true });
const jobsFile = path.join(constanceDir, "jobs.json");
fs.writeFileSync(jobsFile, JSON.stringify({
  goal: { id: "g-routekind", text: "1. probe route kinds", dir: repo, status: "running", startedAt: NOW },
  jobs: [], next: 1, guards: {},
}));
const lastJob = () => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.at(-1);

try {
  // --kind hard: the job records the lead's hard-model route.
  {
    const r = run("delegate", "--agent", "antigravity", "--task", "probe a hard change", "--kind", "hard");
    assert.equal(r.status, 0, `delegate --kind hard exits 0: ${r.stderr}`);
    const j = lastJob();
    assert.ok(j, "a job was recorded");
    assert.equal(j.status, "finished", "practice mode: born finished, nothing launched");
    assert.equal(j.routeKind, "hard");
    assert.ok(j.route && j.route.agent === "antigravity", `route names the lead agent: ${JSON.stringify(j.route)}`);
    assert.equal(j.route.model, HARD_MODEL, `hard routes to ${HARD_MODEL}: ${j.routeWhy}`);
    assert.equal(j.route.pool, poolOf(HARD_MODEL), "the route names the model's catalog pool");
    assert.ok(typeof j.routeWhy === "string" && j.routeWhy.trim().length > 0, "routeWhy is non-empty");
    assert.ok(j.route.why && j.route.why.trim().length > 0, "the route's own why is non-empty");
    assert.match(j.routeWhy, /hard work goes to Claude Sonnet 5\.5/, `the why says where it went: ${j.routeWhy}`);
    assert.ok(!j.pid, "practice mode launched nothing");
  }

  // --kind routine: the catalog's routine pick on its own pool.
  {
    const r = run("delegate", "--agent", "antigravity", "--task", "probe a routine change", "--kind", "routine");
    assert.equal(r.status, 0, `delegate --kind routine exits 0: ${r.stderr}`);
    const j = lastJob();
    assert.ok(j, "a second job was recorded");
    assert.equal(j.routeKind, "routine");
    assert.equal(j.route.model, ROUTINE_MODEL, `routine routes to the catalog pick ${ROUTINE_MODEL}: ${j.routeWhy}`);
    assert.equal(j.route.pool, poolOf(ROUTINE_MODEL), "the routine route names its catalog pool");
    assert.ok(typeof j.routeWhy === "string" && j.routeWhy.trim().length > 0, "routeWhy is non-empty");
    assert.ok(j.route.why && j.route.why.trim().length > 0, "the route's own why is non-empty");
    assert.ok(!j.pid, "practice mode launched nothing");
  }

  assert.equal(JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.length, 2, "exactly the two delegated jobs");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-handouts.routekind-ultra: tests passed");
