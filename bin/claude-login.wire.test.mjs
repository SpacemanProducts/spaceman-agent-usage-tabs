// Wiring test for the Claude login renewal in bin/collect.mjs: a fake HOME,
// a stub PATH whose `claude` is a shell script (never the real CLI), and a
// --import preload that stubs fetch so no network is touched. Proves:
//   - expired login + stale reading -> the fake claude is run once, and when
//     it cannot renew, data.json marks loginExpired with the exact status;
//   - a second run inside 10 minutes does not run claude again (stamp file);
//   - a fake claude that rewrites .credentials.json -> the reading proceeds;
//   - ordinary input (current login, or a fresh cached reading) never runs
//     claude at all.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const COLLECT = path.join(here, "collect.mjs");
const EXPIRED_STATUS = "Claude sign-in expired: open Claude Code once";

const root = makeScratchDir("claude-login-wire-");
assert.ok(root, "no writable scratch dir outside the plugins folder");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const bin = path.join(root, "bin");
fs.mkdirSync(bin, { recursive: true });
fs.symlinkSync(process.execPath, path.join(bin, "node"));
const stub = (name, body) => { const p = path.join(bin, name); fs.writeFileSync(p, `#!/bin/sh\n${body}\n`); fs.chmodSync(p, 0o755); };
stub("omarchy-agent-usage-update", "exit 0");
stub("omarchy-agent-account-list", "echo '[]'");
// The fake claude: logs its argv, and only "renews" when FAKE_CLAUDE_RENEW=1
// by writing fresh credentials over the file the collector reads.
stub("claude", `echo "$@" >> "$FAKE_CLAUDE_LOG"
if [ "$FAKE_CLAUDE_RENEW" = "1" ]; then printf '%s' "$FAKE_CLAUDE_NEWCREDS" > "$FAKE_CLAUDE_CREDS"; fi
exit 0`);

const fetchStub = path.join(root, "fake-fetch.mjs");
fs.writeFileSync(fetchStub, `import fs from "node:fs";
globalThis.fetch = async (url) => {
  if (process.env.FAKE_FETCH_LOG) fs.appendFileSync(process.env.FAKE_FETCH_LOG, String(url) + "\\n");
  return new Response(JSON.stringify({
    five_hour: { utilization: 10, resets_at: "2099-01-01T00:00:00Z" },
    seven_day: { utilization: 5, resets_at: "2099-01-01T00:00:00Z" },
  }), { status: 200 });
};
`);

const FUTURE = Date.now() + 3600e3;
const PAST = Date.now() - 1000;
const credsJson = (expiresAt) => JSON.stringify({ claudeAiOauth: { accessToken: "fake-token", expiresAt, subscriptionType: "pro" } });
const renewedCreds = credsJson(FUTURE);

function scenario(name) {
  const dir = path.join(root, name);
  const home = path.join(dir, "home");
  const state = path.join(dir, "xdg");
  const claudeDir = path.join(dir, "claude");
  const outDir = path.join(state, "omarchy", "agent-usage-tabs");
  for (const d of [home, claudeDir, outDir, path.join(dir, "xdg-config"), path.join(dir, "xdg-data"), path.join(dir, "xdg-cache"), path.join(dir, "xdg-runtime")])
    fs.mkdirSync(d, { recursive: true });
  const credsFile = path.join(claudeDir, ".credentials.json");
  const claudeLog = path.join(dir, "claude.log");
  const env = {
    ...process.env,
    HOME: home,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: path.join(dir, "xdg-config"),
    XDG_DATA_HOME: path.join(dir, "xdg-data"),
    XDG_CACHE_HOME: path.join(dir, "xdg-cache"),
    XDG_RUNTIME_DIR: path.join(dir, "xdg-runtime"),
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
    DISPLAY: "", WAYLAND_DISPLAY: "",
    CLAUDE_CONFIG_DIR: claudeDir,
    GROK_HOME: path.join(home, ".grok"),
    AGY_DIR: path.join(dir, "agy-empty"),
    PATH: bin,
    CONSTANCE_NO_SYSTEM_PATH: "1",
    FAKE_CLAUDE_LOG: claudeLog,
    FAKE_CLAUDE_CREDS: credsFile,
  };
  const run = (extraEnv = {}) => {
    const r = spawnSync(process.execPath,
      ["--import", pathToFileURL(fetchStub).href, COLLECT, "--volume", "0", "--notify", "101"],
      { encoding: "utf8", env: { ...env, ...extraEnv }, timeout: 120000 });
    assert.equal(r.status, 0, `collect failed:\n${r.stderr}\n${r.stdout}`);
    const data = JSON.parse(fs.readFileSync(path.join(outDir, "data.json"), "utf8"));
    return data.agents.find((a) => a.id === "claude");
  };
  const fetchLog = path.join(dir, "fetch.log");
  const usageCalls = () => (fs.existsSync(fetchLog) ? fs.readFileSync(fetchLog, "utf8").trim().split("\n").filter((u) => u.includes("api.anthropic.com/api/oauth/usage")).length : 0);
  const claudeCalls = () => (fs.existsSync(claudeLog) ? fs.readFileSync(claudeLog, "utf8").trim().split("\n").filter(Boolean).length : 0);
  return { dir, credsFile, outDir, env, run, usageCalls, claudeCalls, claudeLog, fetchEnv: { FAKE_FETCH_LOG: fetchLog } };
}

// ---- A: expired login, stale reading (no prior data), CLI cannot renew
{
  const s = scenario("expired");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  const claude = s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 1, "the fake claude was run exactly once");
  assert.match(fs.readFileSync(s.claudeLog, "utf8"), /-p ok --model haiku/, "smallest headless renewal call");
  assert.equal(claude.loginExpired, true);
  assert.equal(claude.status, EXPIRED_STATUS);
  assert.equal(s.usageCalls(), 0, "no usage fetch while the login is dead");
  assert.ok(fs.existsSync(path.join(s.outDir, "claude-login.json")), "renew stamp file in the collector state dir");

  // B: a second run inside the cooldown does not run claude again.
  s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 1, "throttled: claude not run twice within 10 minutes");
  const again = JSON.parse(fs.readFileSync(path.join(s.outDir, "data.json"), "utf8")).agents.find((a) => a.id === "claude");
  assert.equal(again.loginExpired, true);
  assert.equal(again.status, EXPIRED_STATUS);
}

// ---- C: expired login, the CLI renews it -> normal reading resumes
{
  const s = scenario("renewed");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  const claude = s.run({ ...s.fetchEnv, FAKE_CLAUDE_RENEW: "1", FAKE_CLAUDE_NEWCREDS: renewedCreds });
  assert.equal(s.claudeCalls(), 1);
  assert.notEqual(claude.loginExpired, true, "flag cleared once the login is current");
  assert.equal(claude.status, "");
  assert.equal(claude.plan, "Pro");
  assert.equal(claude.limits.length, 2, "session + weekly meters from the stubbed endpoint");
  assert.equal(s.usageCalls(), 1);
}

// ---- D: ordinary input — a current login never triggers the CLI
{
  const s = scenario("current");
  fs.writeFileSync(s.credsFile, credsJson(FUTURE));
  const claude = s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 0, "current login: claude never run");
  assert.notEqual(claude.loginExpired, true);
  assert.equal(claude.status, "");
  assert.equal(s.usageCalls(), 1);
}

// ---- E: ordinary input — a fresh cached reading never triggers the CLI,
//         even with an expired login on disk
{
  const s = scenario("fresh-cache");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  fs.writeFileSync(path.join(s.outDir, "data.json"), JSON.stringify({
    schemaVersion: 1, version: "test", generatedAt: Date.now(), weekly: null,
    agents: [{
      id: "claude", name: "Claude Code", installed: true, plan: "Pro", status: "",
      limits: [{ title: "Session", percent: 0.5, resetsAt: "2099-01-01T00:00:00Z" }],
      limitsFetchedAt: Date.now(), models: [], modelScope: "", days: [], today: 0,
      hasTokens: false, signedIn: true, resets: null,
    }],
  }));
  const claude = s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 0, "fresh reading: claude never run");
  assert.equal(s.usageCalls(), 0, "fresh cache: no fetch either");
  assert.equal(claude.status, "");
  assert.equal(claude.limits.length, 1);
}

console.log("claude-login.wire: all tests passed");
