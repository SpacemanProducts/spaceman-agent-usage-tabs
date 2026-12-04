import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expireLive, runCollect, refreshModels, modelRejected, removalPassed, cachedLiveIds } from "./refresh-models.mjs";
import { buildModels, loadSeen } from "./models.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "refresh-models.mjs");

function scratch() {
  try {
    return fs.mkdtempSync(path.join("/var/tmp", "refresh-models-test-"));
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), "refresh-models-test-"));
  }
}

const dirs = [];
function tmp() { const d = scratch(); dirs.push(d); return d; }

function readCache(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "live-models.json"), "utf8"));
}

// expireLive: known agent entry gets at=0, keeps its models; other entries untouched
{
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "live-models.json"), JSON.stringify({
    grok: { at: 123456, models: [{ id: "grok-1" }] },
    devin: { at: 999, models: [{ id: "swe-1" }] },
  }));
  assert.equal(expireLive(dir, "grok"), null);
  const cache = readCache(dir);
  assert.equal(cache.grok.at, 0, "grok.at expired");
  assert.deepEqual(cache.grok.models, [{ id: "grok-1" }], "models kept as last-good fallback");
  assert.equal(cache.devin.at, 999, "other agent's entry untouched");
  assert.deepEqual(cache.devin.models, [{ id: "swe-1" }]);
}

// missing file -> null and no file created
{
  const dir = tmp();
  assert.equal(expireLive(dir, "grok"), null);
  assert.equal(fs.existsSync(path.join(dir, "live-models.json")), false, "no file created");
}

// unknown agent id in an existing file -> null, file unchanged
{
  const dir = tmp();
  const before = JSON.stringify({ grok: { at: 5, models: [] } });
  fs.writeFileSync(path.join(dir, "live-models.json"), before);
  assert.equal(expireLive(dir, "not-an-agent"), null);
  assert.equal(fs.readFileSync(path.join(dir, "live-models.json"), "utf8"), before, "file unchanged");
}

// garbage JSON -> error string, no throw
{
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "live-models.json"), "{ not json");
  const err = expireLive(dir, "grok");
  assert.equal(typeof err, "string");
  assert.match(err, /not valid JSON/);
}

// runCollect forwards args after the collect.mjs path to the spawn and returns its status
{
  let seen;
  const status = runCollect(["--foo", "bar"], {
    spawn: (cmd, argv, opts) => { seen = { cmd, argv, opts }; return { status: 7 }; },
  });
  assert.equal(status, 7);
  assert.equal(seen.cmd, process.execPath);
  assert.equal(seen.argv[0], path.join(HERE, "collect.mjs"));
  assert.deepEqual(seen.argv.slice(1), ["--foo", "bar"], "args after the collect.mjs path forwarded");
}
{
  // status null (signal/failed spawn) -> 1
  const status = runCollect([], { spawn: () => ({ status: null }) });
  assert.equal(status, 1);
}

// CLI: unknown agent id prints 'No live model list for' and exits 0 (never runs collect.mjs)
{
  const home = tmp();
  const r = spawnSync(process.execPath, [SCRIPT, "not-an-agent"], {
    env: { ...process.env, HOME: home, XDG_STATE_HOME: home },
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /No live model list for not-an-agent/);
}

// CLI: no args exits 0 silently
{
  const home = tmp();
  const r = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, HOME: home, XDG_STATE_HOME: home },
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "silent with no args");
}

// ---- modelRejected: a run's output saying the agent refused the model ----
{
  const REJECTS = [
    'Error: unknown model "gemini-3.8-flash-high"',
    "error: invalid model id: foo",
    "unsupported model: gpt-oss-120b",
    "model gemini-4-hydrogen is not available",
    'model "Claude Opus 4.6" is not available',
    "the requested model claude-sonnet-4-6 does not exist",
    "model gpt-oss-120b-medium has been removed",
    "this model is no longer supported",
    "model gemini-3.8-flash-high is deprecated",
    "There's an issue with the selected model (opus). It may not exist or you may not have access to it.",
    "exit code 1: Error: model \"x\" not found",
    "fatal: no such model grok-4.7",
    "failed to launch: the model is unavailable",
  ];
  for (const text of REJECTS) assert.ok(modelRejected(text), `should match: ${JSON.stringify(text.slice(0, 70))}`);

  // Ordinary text — prose a worker could legitimately write — must NOT match.
  const ORDINARY = [
    "I picked the model that is not available in stores.",
    "This model does not exist in the dataset, so I generated a synthetic one.",
    "The model is not available on the free tier; the paid plan has it.",
    "model availability: the model is not available in the EU",
    "rate limit exceeded for model gemini-3.8-flash-high",
    "all tests passed; the model scored 0.9",
    "the migration removed the old model column from the table",
    "the model file could not be loaded, retrying",
    "there is no issue with the model output",
    "job finished: wrote 3 files, model usage 12k tokens",
    "",
  ];
  for (const text of ORDINARY) assert.ok(!modelRejected(text), `must not match: ${JSON.stringify(text.slice(0, 70))}`);
}

// ---- removalPassed: a catalog removal date that passed since the fetch ----
{
  const cat = { agents: { antigravity: { models: [
    { name: "Old", removal: "2026-12-01" },
    { name: "Future", removal: "2027-01-15" },
    { name: "Undated", removal: null },
  ] } } };
  const NOW = Date.parse("2026-12-02T04:00:00Z");
  // Fetched 2026-12-01T23:00Z — before the removal day ended, so the cache may
  // still carry it -> due.
  assert.equal(removalPassed("antigravity", { catalog: cat, lastRefreshAt: Date.parse("2026-12-01T23:00:00Z"), now: NOW }), true);
  // Fetched 2026-12-02T02:00Z — after the removal day ended -> the fresh list
  // already reflects it -> not due.
  assert.equal(removalPassed("antigravity", { catalog: cat, lastRefreshAt: Date.parse("2026-12-02T02:00:00Z"), now: NOW }), false);
  // Removal still in the future -> never due.
  assert.equal(removalPassed("antigravity", { catalog: { agents: { antigravity: { models: [{ name: "F", removal: "2027-01-15" }] } } }, lastRefreshAt: 0, now: NOW }), false);
  // Removal today has not fully passed yet (same rule rankModels uses).
  assert.equal(removalPassed("antigravity", { catalog: { agents: { antigravity: { models: [{ name: "T", removal: "2026-12-02" }] } } }, lastRefreshAt: 0, now: NOW }), false);
  // No catalog entry / bad shapes -> false, never throws.
  assert.equal(removalPassed("grok", { catalog: cat, lastRefreshAt: 0, now: NOW }), false);
  assert.equal(removalPassed("antigravity", { catalog: { agents: {} }, lastRefreshAt: 0, now: NOW }), false);
  assert.equal(removalPassed("antigravity", { catalog: null, lastRefreshAt: 0, now: NOW }), false);
}

// ---- refreshModels end to end: fake `agy` on PATH, fake HOME, real spawn --
// The child calls refreshModels() exactly the way the job runner will; the
// only fake is the `agy` binary itself and the HOME/XDG dirs.
const CHILD = `
import { refreshModels } from ${JSON.stringify(new URL("./refresh-models.mjs", import.meta.url).href)};
const r = refreshModels("antigravity", {
  report: process.env.REPORT || "",
  catalog: process.env.CATALOG_JSON ? JSON.parse(process.env.CATALOG_JSON) : undefined,
  now: process.env.NOW ? Number(process.env.NOW) : undefined,
});
console.log("RESULT " + JSON.stringify(r));
`;

function fakeHome() {
  const home = tmp();
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const countFile = path.join(home, "agy-count");
  fs.writeFileSync(path.join(bin, "agy"),
    `#!/bin/sh\necho ran >> ${JSON.stringify(countFile)}\nprintf 'gemini-new\\tGemini New\\nclaude-new\\tClaude New\\n'\n`,
    { mode: 0o755 });
  const state = path.join(home, ".local/state/omarchy/agent-usage-tabs");
  fs.mkdirSync(state, { recursive: true });
  return { home, countFile, state };
}

function seedCache(state, at) {
  fs.writeFileSync(path.join(state, "live-models.json"), JSON.stringify({
    antigravity: { at, models: [{ id: "gemini-old", name: "Gemini Old" }] },
  }));
}

function runCheck({ home, report = "", catalogJson, now }) {
  const env = { ...process.env, HOME: home, PATH: `${path.join(home, "bin")}${path.delimiter}${process.env.PATH}`, REPORT: report };
  delete env.XDG_STATE_HOME;
  if (catalogJson !== undefined) env.CATALOG_JSON = JSON.stringify(catalogJson);
  if (now !== undefined) env.NOW = String(now);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], { env, encoding: "utf8" });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  const line = r.stdout.trim().split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, `no RESULT in stdout: ${r.stdout}`);
  return JSON.parse(line.slice(7));
}

const agyRuns = (countFile) => (fs.existsSync(countFile) ? fs.readFileSync(countFile, "utf8").trim().split("\n").length : 0);

// 1. Fresh cache + a rejection report -> the 6h cache is bypassed, agy runs.
{
  const { home, countFile, state } = fakeHome();
  const now = Date.now();
  seedCache(state, now - 3600e3); // 1h old: fresh
  const r = runCheck({ home, report: 'Error: unknown model "gemini-old"', catalogJson: { agents: {} }, now });
  assert.equal(r.due, true, "rejection makes the refresh due");
  assert.equal(agyRuns(countFile), 1, "agy models really ran despite the fresh cache");
  const cache = JSON.parse(fs.readFileSync(path.join(state, "live-models.json"), "utf8"));
  assert.deepEqual(cache.antigravity.models.map((m) => m.id), ["gemini-new", "claude-new"], "cache holds the refetched list");
}

// 2. Fresh cache + a passed removal date -> refetched even with a clean report.
{
  const { home, countFile, state } = fakeHome();
  const now = Date.parse("2026-12-02T04:00:00Z");
  seedCache(state, Date.parse("2026-12-01T23:00:00Z")); // 5h old: fresh, pre-removal-day-end
  const catalog = { agents: { antigravity: { models: [{ name: "Gemini Old", removal: "2026-12-01" }] } } };
  const r = runCheck({ home, report: "job finished cleanly", catalogJson: catalog, now });
  assert.equal(r.due, true, "passed removal date makes the refresh due");
  assert.match(r.why, /removal/);
  assert.equal(agyRuns(countFile), 1, "agy models really ran");
}

// 3. Fresh cache + nothing happened -> the cache is served, agy never runs.
{
  const { home, countFile, state } = fakeHome();
  const now = Date.now();
  seedCache(state, now - 3600e3);
  const r = runCheck({ home, report: "all done, wrote the files", catalogJson: { agents: {} }, now });
  assert.equal(r.due, false, "nothing happened -> no refresh");
  assert.equal(agyRuns(countFile), 0, "agy models did not run");
}

// refreshModels unit-level: unknown agent and injected run, no spawn at all.
{
  const dir = tmp();
  assert.equal(refreshModels("not-an-agent", { stateDir: dir }).due, false);
  let calls = 0;
  const r = refreshModels("antigravity", {
    stateDir: dir, env: {}, run: () => { calls++; return "gemini-x\tGemini X\n"; },
    report: "Error: invalid model", catalog: { agents: {} }, now: 1000,
  });
  assert.equal(r.due, true);
  assert.equal(calls, 1, "injected run used, no real spawn");
  assert.equal(r.models[0].id, "gemini-x");
  // The automatic --check path must NOT mark seen: the user never pressed
  // Refresh, so the "new models" notice has to stay up.
  const cache = JSON.parse(fs.readFileSync(path.join(dir, "live-models.json"), "utf8"));
  assert.equal(cache.seen, undefined, "auto refresh leaves the seen list alone");
}

// ---- cachedLiveIds: the ids a refresh should mark as seen ------------------
{
  const dir = tmp();
  assert.deepEqual(cachedLiveIds(dir, "grok"), [], "missing file -> []");
  fs.writeFileSync(path.join(dir, "live-models.json"), JSON.stringify({
    grok: { at: 1, models: [{ id: "g1" }, { name: "no-id" }, null, { id: "g2" }] },
    seen: { grok: ["old"] },
  }));
  assert.deepEqual(cachedLiveIds(dir, "grok"), ["g1", "g2"], "string ids only, order kept");
  assert.deepEqual(cachedLiveIds(dir, "missing"), []);
  fs.writeFileSync(path.join(dir, "live-models.json"), "{ junk");
  assert.deepEqual(cachedLiveIds(dir, "grok"), [], "bad JSON -> []");
}

// ---- CLI end to end: real `refresh-models.mjs antigravity` -> real collect.mjs
// -> fake `agy` on a stub PATH (same sandboxing as catalog.test.mjs). The
// collector caches agy's list; refresh-models then records those ids as seen,
// which is exactly what makes buildModels stop flagging them isNew.
{
  const home = tmp();
  const stubBin = path.join(home, "stubbin");
  fs.mkdirSync(stubBin, { recursive: true });
  const state = path.join(home, "state");
  const stub = (name, body = "exit 0") => {
    const p = path.join(stubBin, name);
    fs.writeFileSync(p, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(p, 0o755);
  };
  fs.symlinkSync(process.execPath, path.join(stubBin, "node"));
  // `agy models` prints one live id no models.json entry will claim; every
  // other agy call (the usage collectors) gets empty success.
  stub("agy", "if [ \"$1\" = \"models\" ]; then printf 'gemini-new\\tGemini New\\n'; fi\nexit 0");
  stub("omarchy-agent-account-list", "echo '[]'");
  stub("secret-tool", "exit 1");
  for (const c of ["notify-send", "omarchy-agent-usage-update", "grok", "opencode", "devin", "kiro-cli", "kilo", "codex", "amp", "gh"]) stub(c);

  const r = spawnSync(process.execPath, [SCRIPT, "antigravity"], {
    encoding: "utf8", timeout: 120000,
    env: {
      PATH: stubBin, HOME: home, XDG_STATE_HOME: state,
      XDG_CONFIG_HOME: path.join(home, "config"), CONSTANCE_NO_SYSTEM_PATH: "1",
    },
  });
  assert.equal(r.status, 0, `refresh-models CLI failed:\n${r.stderr || r.stdout}`.slice(0, 800));

  const tabsDir = path.join(state, "omarchy", "agent-usage-tabs");
  const cache = JSON.parse(fs.readFileSync(path.join(tabsDir, "live-models.json"), "utf8"));
  assert.deepEqual(cache.antigravity.models.map((m) => m.id), ["gemini-new"], "collector cached agy's list");
  assert.deepEqual(cache.seen.antigravity, ["gemini-new"], "the pressed Refresh recorded the shown ids as seen");

  // The same live list: new before the refresh (empty seen), normal after.
  const live = cache.antigravity.models;
  const before = buildModels({ live, config: [], seen: [] });
  assert.equal(before.newModels, 1, "unlisted live id counts as new");
  assert.equal(before.find((x) => x.name === "Gemini New").isNew, true);
  const after = buildModels({ live, config: [], seen: loadSeen("antigravity", { stateDir: tabsDir }) });
  assert.equal(after.newModels, 0, "after refresh-models ran, the same list is no longer new");
  assert.ok(after.every((x) => !x.isNew), "rows stay as normal rows");
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
console.log("refresh-models: tests passed");
