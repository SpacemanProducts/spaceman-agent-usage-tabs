import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// collect.plandetect.test.mjs: bin/collect.mjs's plan-detection block
// (bin/plan-signals.mjs + bin/plan-detect.mjs) exercised end to end — the
// collector runs against a scratch HOME/XDG_STATE_HOME and the finished
// data.json is checked, never the modules directly. collect.test.mjs covers
// the bare happy path; this file covers what only a real run shows:
//
//   a. creds    a fake ~/.claude/.credentials.json with
//               claudeAiOauth.subscriptionType "pro" (and a token that must
//               never reach data.json) -> claude's planDetect is known "pro".
//   b. bare     no credential files anywhere -> every plan-detect agent is
//               honestly unknown (known false, plan null, a why or missing
//               reason), while an agent's ordinary `plan` field is untouched.
//   c. pick     settings.json constancePlanPicks { codex: pro-100 } -> codex's
//               planDetect.pickedByYou is true (the pick is one of the
//               candidates the ambiguous "Pro" report produced).
//   d. shape    planDetect carries only its whitelisted keys, with a real
//               ISO checkedAt — asserted on every agent of every run.
//
// Every file a run touches lives under one mkdtemp dir per scenario; nothing
// here reads or writes the real home folder, the network, or a real agent CLI.

const here = path.dirname(fileURLToPath(import.meta.url));
const COLLECT = path.join(here, "collect.mjs");
const tmpdirs = [];
const mkTmp = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `collect-plandetect-${tag}-`)); tmpdirs.push(d); return d; };

const PLAN_IDS = ["claude", "codex", "grok", "antigravity", "copilot"];
const PLANDETECT_KEYS = ["plan", "name", "known", "candidates", "why", "pickedByYou", "source", "missing", "checkedAt"];

// Same scratch-env recipe as collect.deep.test.mjs: fake bins on PATH make
// isInstalled() see them, PATH is ONLY the stub dir (collect.mjs falls back
// to /usr/local/bin and /usr/bin only when PATH is unset or empty, so real
// CLIs like opencode — which can hang — never resolve), `node` is symlinked
// in for the collector's own `node` spawns, the omarchy helpers are shadowed
// so builtin records stay exactly as written and no account list leaks in,
// DBUS/XDG_RUNTIME are dead so keyring/secret-tool can never answer, and
// live-models.json is pre-seeded fresh so `agy models` is never spawned.
function makeEnv(tag, { fakes = [] } = {}) {
  const dir = mkTmp(tag);
  const home = path.join(dir, "home");
  const xdg = path.join(dir, "xdg");
  const fakeBin = path.join(dir, "bin");
  const outDir = path.join(xdg, "omarchy", "agent-usage-tabs");
  const builtinDir = path.join(xdg, "omarchy", "agents", "usage");
  for (const d of [
    path.join(home, ".claude"), outDir, builtinDir, fakeBin,
    path.join(dir, "xdg-runtime"), path.join(dir, "agy-home"),
    path.join(dir, "xdg-config"), path.join(dir, "xdg-data"), path.join(dir, "xdg-cache"),
  ]) fs.mkdirSync(d, { recursive: true });
  const scripts = {
    "omarchy-agent-usage-update": "#!/bin/sh\nexit 0\n",
    "omarchy-agent-account-list": "#!/bin/sh\necho '[]'\n",
    ...Object.fromEntries(fakes.map((b) => [b, "#!/bin/sh\nexit 0\n"])),
  };
  for (const [b, src] of Object.entries(scripts)) fs.writeFileSync(path.join(fakeBin, b), src, { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(fakeBin, "node"));
  fs.writeFileSync(path.join(outDir, "live-models.json"),
    JSON.stringify({ antigravity: { at: Date.now(), models: [{ id: "m", name: "M" }] } }));
  const env = {
    ...process.env,
    HOME: home,
    XDG_STATE_HOME: xdg,
    XDG_CONFIG_HOME: path.join(dir, "xdg-config"),
    XDG_DATA_HOME: path.join(dir, "xdg-data"),
    XDG_CACHE_HOME: path.join(dir, "xdg-cache"),
    XDG_RUNTIME_DIR: path.join(dir, "xdg-runtime"),
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
    DISPLAY: "", WAYLAND_DISPLAY: "",
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    GROK_HOME: path.join(home, ".grok"),
    AGY_DIR: path.join(dir, "agy-home"),
    PATH: fakeBin,
    CONSTANCE_NO_SYSTEM_PATH: "1",
  };
  return { dir, home, xdg, fakeBin, outDir, builtinDir, env };
}

// --notify 101 keeps every percent under the warn threshold and --volume 0
// keeps the cha-ching off; notify-send itself can never reach a session bus.
function runCollect(env, args = ["--notify", "101", "--volume", "0"], timeout = 240000) {
  return spawnSync(process.execPath, [COLLECT, ...args], { encoding: "utf8", env, timeout });
}
const readJsonFile = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const agentOf = (data, id) => data.agents.find((a) => a.id === id);

const isIso = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));

// (d) planDetect's shape, checked on every agent that carries one.
function assertPlanDetectShape(data, tag) {
  for (const a of data.agents) {
    if (!("planDetect" in a)) continue;
    const pd = a.planDetect;
    assert.ok(pd && typeof pd === "object" && !Array.isArray(pd), `${tag}/${a.id}: planDetect is an object`);
    for (const k of Object.keys(pd))
      assert.ok(PLANDETECT_KEYS.includes(k), `${tag}/${a.id}: planDetect has unexpected key "${k}"`);
    for (const k of ["plan", "known", "checkedAt"])
      assert.ok(k in pd, `${tag}/${a.id}: planDetect missing "${k}"`);
    assert.ok(isIso(pd.checkedAt), `${tag}/${a.id}: checkedAt is an ISO timestamp`);
    assert.ok(Array.isArray(pd.candidates), `${tag}/${a.id}: candidates is a list`);
    assert.equal(typeof pd.pickedByYou, "boolean", `${tag}/${a.id}: pickedByYou is a boolean`);
  }
}

try {
  // ------------------------------------------------ (a) claude credentials
  {
    const e = makeEnv("creds");
    // subscriptionType "pro" is a real catalog plan id; the token stands in
    // for a live OAuth access token and must never be copied into data.json.
    fs.writeFileSync(path.join(e.home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "tok-SECRET-123", expiresAt: Date.now() + 3600 * 1000, subscriptionType: "pro" },
    }));

    const r = runCollect(e.env);
    assert.equal(r.status, 0, `collect.mjs failed:\n${r.stderr}\n${r.stdout}`);
    const raw = fs.readFileSync(path.join(e.outDir, "data.json"), "utf8");
    assert.ok(!raw.includes("tok-SECRET-123"), "the OAuth token never reaches data.json");
    const data = JSON.parse(raw);
    const claude = agentOf(data, "claude");
    assert.ok(claude.planDetect, "claude carries planDetect");
    assert.equal(claude.planDetect.plan, "pro");
    assert.equal(claude.planDetect.known, true);
    assert.ok(isIso(claude.planDetect.checkedAt), "checkedAt is an ISO timestamp");
    assertPlanDetectShape(data, "creds");
  }

  // ------------------------------------- (b)(c) bare run, then a saved pick
  {
    const e = makeEnv("bare", { fakes: ["codex"] });
    // Codex "installed" through its builtin record: tierLabel "Pro" is the
    // ordinary `plan` field (and doubles as a plan signal), while the three
    // catalog "Pro" plans (pro-100/200/500) stay ambiguous -> known false.
    fs.writeFileSync(path.join(e.builtinDir, "codex.json"), JSON.stringify({
      tierLabel: "Pro", ready: true, usageStatusText: "",
      limits: [], recentDays: [], modelUsage: {},
    }));

    // (b) no credential files anywhere: every plan-detect agent is honestly
    // unknown, and codex's ordinary plan field is still exactly what the
    // builtin record reported.
    let r = runCollect(e.env);
    assert.equal(r.status, 0, `collect.mjs failed:\n${r.stderr}\n${r.stdout}`);
    let data = readJsonFile(path.join(e.outDir, "data.json"));
    for (const id of PLAN_IDS) {
      const a = agentOf(data, id);
      assert.ok(a.planDetect, `${id} carries planDetect`);
      const pd = a.planDetect;
      assert.equal(pd.known, false, `${id}: known false with no credentials`);
      assert.equal(pd.plan, null, `${id}: plan null with no credentials`);
      assert.ok(pd.why || pd.missing, `${id}: a why or missing reason is given`);
    }
    const codex = agentOf(data, "codex");
    assert.equal(codex.plan, "Pro", "the existing plan field is unchanged by planDetect");
    assert.equal(codex.planDetect.pickedByYou, false);
    assertPlanDetectShape(data, "bare");

    // (c) a saved pick that is one of codex's candidates wins: pickedByYou.
    fs.writeFileSync(path.join(e.outDir, "settings.json"), JSON.stringify({
      constancePlanPicks: { codex: { plan: "pro-100", at: 1 } },
    }));
    r = runCollect(e.env);
    assert.equal(r.status, 0, `second collect.mjs failed:\n${r.stderr}\n${r.stdout}`);
    data = readJsonFile(path.join(e.outDir, "data.json"));
    const picked = agentOf(data, "codex");
    assert.equal(picked.planDetect.pickedByYou, true, "the owner's pick is marked");
    assert.equal(picked.planDetect.plan, "pro-100");
    assert.equal(picked.plan, "Pro", "the existing plan field is still unchanged");
    assertPlanDetectShape(data, "pick");
  }
} finally {
  for (const d of tmpdirs) fs.rmSync(d, { recursive: true, force: true });
}

console.log("collect.plandetect: all assertions passed");
