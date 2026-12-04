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
// The fake claude: logs its argv, only "renews" when FAKE_CLAUDE_RENEW=1 by
// writing fresh credentials over the file the collector reads, and exits with
// FAKE_CLAUDE_EXIT (default 0) so a failed run can be staged.
const CLAUDE_STUB = `echo "$@" >> "$FAKE_CLAUDE_LOG"
if [ "$FAKE_CLAUDE_RENEW" = "1" ]; then printf '%s' "$FAKE_CLAUDE_NEWCREDS" > "$FAKE_CLAUDE_CREDS"; fi
exit "\${FAKE_CLAUDE_EXIT:-0}"`;
const claudeBin = path.join(bin, "claude");
stub("claude", CLAUDE_STUB);
const restoreClaude = () => stub("claude", CLAUDE_STUB);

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
  assert.equal(claude.loginRenew?.result, "still-expired", "ran ok but expiresAt still past");
  assert.equal(typeof claude.loginRenew?.at, "number");
  const renewFile = path.join(s.outDir, "claude-login.json");
  assert.ok(fs.existsSync(renewFile), "renew stamp file in the collector state dir");
  const rec = JSON.parse(fs.readFileSync(renewFile, "utf8"));
  assert.equal(rec.result, "still-expired");
  assert.equal(typeof rec.at, "number");

  // B: a second run inside the cooldown does not run claude again, and the
  //    record says so while keeping the previous attempt readable.
  s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 1, "throttled: claude not run twice within 10 minutes");
  const again = JSON.parse(fs.readFileSync(path.join(s.outDir, "data.json"), "utf8")).agents.find((a) => a.id === "claude");
  assert.equal(again.loginExpired, true);
  assert.equal(again.status, EXPIRED_STATUS);
  assert.equal(again.loginRenew?.result, "cooldown");
  const cooled = JSON.parse(fs.readFileSync(renewFile, "utf8"));
  assert.equal(cooled.result, "cooldown");
  assert.equal(cooled.lastAttempt?.result, "still-expired", "previous attempt kept as lastAttempt");
  assert.equal(cooled.lastAttempt?.at, rec.at);
}

// ---- C: expired login, the CLI renews it -> normal reading resumes
{
  const s = scenario("renewed");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  const claude = s.run({ ...s.fetchEnv, FAKE_CLAUDE_RENEW: "1", FAKE_CLAUDE_NEWCREDS: renewedCreds });
  assert.equal(s.claudeCalls(), 1);
  assert.equal(claude.loginRenew?.result, "renewed");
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
  assert.equal(claude.loginRenew?.result, "fresh");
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
  assert.equal(claude.loginRenew ?? null, null, "no renew decision recorded yet");
}

// ---- F: no .credentials.json at all -> no-login, claude never run
{
  const s = scenario("no-login");
  const claude = s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 0, "no login: claude never run");
  assert.equal(claude.status, "Not signed in — run `claude` to log in.");
  assert.equal(claude.signedIn, false);
  assert.equal(claude.loginRenew?.result, "no-login");
  assert.equal(s.usageCalls(), 0);
  const rec = JSON.parse(fs.readFileSync(path.join(s.outDir, "claude-login.json"), "utf8"));
  assert.equal(rec.result, "no-login");
  assert.match(rec.detail, /no \.credentials\.json/);
}

// ---- G: claude on PATH for the installed check but the exec fails ENOENT
//         (bad interpreter) -> no-cli, login still reported expired
{
  const s = scenario("no-cli");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  fs.writeFileSync(claudeBin, "#!/nonexistent-claude-interp-xyz\nexit 0\n");
  fs.chmodSync(claudeBin, 0o755);
  try {
    const claude = s.run(s.fetchEnv);
    assert.equal(claude.loginExpired, true);
    assert.equal(claude.loginRenew?.result, "no-cli");
    assert.match(claude.loginRenew?.detail || "", /not on PATH/);
    const rec = JSON.parse(fs.readFileSync(path.join(s.outDir, "claude-login.json"), "utf8"));
    assert.equal(rec.result, "no-cli");
  } finally { restoreClaude(); }
}

// ---- H: expired login, claude exits non-zero -> failed with a short reason
{
  const s = scenario("failed");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  const claude = s.run({ ...s.fetchEnv, FAKE_CLAUDE_EXIT: "3" });
  assert.equal(s.claudeCalls(), 1);
  assert.equal(claude.loginExpired, true);
  assert.equal(claude.loginRenew?.result, "failed");
  assert.match(claude.loginRenew?.detail || "", /exited 3/);
  const rec = JSON.parse(fs.readFileSync(path.join(s.outDir, "claude-login.json"), "utf8"));
  assert.equal(rec.result, "failed");
}

// ---- I: a corrupt claude-login.json is ignored — the attempt still runs and
//         the file is rewritten with a real record
{
  const s = scenario("corrupt-state");
  fs.writeFileSync(s.credsFile, credsJson(PAST));
  fs.writeFileSync(path.join(s.outDir, "claude-login.json"), "{not json!!!");
  const claude = s.run(s.fetchEnv);
  assert.equal(s.claudeCalls(), 1, "corrupt stamp does not block the attempt");
  assert.equal(claude.loginRenew?.result, "still-expired");
  const rec = JSON.parse(fs.readFileSync(path.join(s.outDir, "claude-login.json"), "utf8"));
  assert.equal(rec.result, "still-expired");
  assert.equal(typeof rec.at, "number");
}

console.log("claude-login.wire: all tests passed");
