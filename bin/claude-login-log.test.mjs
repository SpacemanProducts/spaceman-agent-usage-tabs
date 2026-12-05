// Item 5 (1.67): the Claude login monitor. Part 1 drives bin/claude-login-log.mjs
// directly (state changes only, each renewal attempt once, pruning, lifetimes,
// ordinary repeated readings add nothing). Part 2 runs the real bin/collect.mjs
// five times against FAKE credentials in a mktemp CLAUDE_CONFIG_DIR (fake HOME,
// fetch stubbed by an --import preload, a fake `claude` that fails or "renews"
// the fake file) and then the real `constance doctor`, which must show the last
// seven days. No real login file, endpoint or notification is touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { noteReading, readLoginLog, readingState, summarize, logFile, KEEP_DAYS } from "./claude-login-log.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-login-log-"));
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
const H = 3600e3, DAY = 24 * H;

// ============================================================ part 1: the module
{
  const dir = path.join(tmp, "pure");
  const T = Date.UTC(2026, 11, 1, 8);
  assert.deepEqual(readLoginLog(dir), [], "no file: empty log");
  // readingState from collector results.
  assert.equal(readingState({ limits: [{}], fetchedAt: T, status: "" }, T + 1000), "fresh");
  assert.equal(readingState({ limits: [{}], fetchedAt: T - 2 * H, status: "Limits unavailable (HTTP 500)." }, T), "stale");
  assert.equal(readingState({ loginExpired: true, limits: [{}], fetchedAt: T - H }, T), "expired");
  assert.equal(readingState({ status: "Not signed in — run `claude` to log in." }, T), "expired");
  assert.equal(readingState({ limits: [{}], fetchedAt: T - 60e3, cached: true }, T), null, "a cached reading is not news");
  assert.equal(readingState(null, T), null);

  assert.equal(noteReading(dir, { state: "fresh" }, T).length, 1);
  // A collector run every minute with the same state adds nothing.
  for (let i = 1; i <= 30; i++) assert.deepEqual(noteReading(dir, { state: "fresh" }, T + i * 60e3), [], "same state: no line");
  noteReading(dir, { state: null }, T + 31 * 60e3);
  assert.equal(readLoginLog(dir).length, 1, "ordinary readings keep the log at one line");
  noteReading(dir, { state: "stale", detail: "Limits unavailable (network)." }, T + H);
  noteReading(dir, { state: "fresh" }, T + H + 5 * 60e3);
  // Login expires at T+8h; the collector tries to renew (failed), cools down, then renews.
  const a1 = { at: T + 8 * H, result: "failed", detail: "claude exited 1" };
  noteReading(dir, { state: "expired", renew: a1 }, T + 8 * H);
  noteReading(dir, { state: "expired", renew: { at: T + 8 * H + 60e3, result: "cooldown", lastAttempt: a1 } }, T + 8 * H + 60e3);
  assert.equal(readLoginLog(dir).filter((e) => e.kind === "renewal").length, 1, "a cooldown is no attempt, and a1 is logged once");
  const a2 = { at: T + 8 * H + 11 * 60e3, result: "renewed", detail: "" };
  noteReading(dir, { state: "fresh", renew: a2 }, T + 8 * H + 11 * 60e3);
  noteReading(dir, { state: "fresh", renew: { at: T + 8 * H + 20 * 60e3, result: "fresh", lastAttempt: a2 } }, T + 8 * H + 20 * 60e3);
  // Next expiry 8 h after the renewal.
  noteReading(dir, { state: "expired", renew: { at: T + 16 * H + 11 * 60e3, result: "no-cli", detail: "claude is not on PATH" } }, T + 16 * H + 11 * 60e3);
  const ev = readLoginLog(dir);
  assert.deepEqual(ev.map((e) => e.kind === "state" ? e.state : e.result),
    ["fresh", "stale", "fresh", "failed", "expired", "renewed", "fresh", "no-cli", "expired"]);
  assert.equal(ev.filter((e) => e.kind === "renewal").length, 3, "three real attempts");
  assert.equal(ev.filter((e) => e.state === "expired").length, 2);
  const sum = summarize(ev, T + 17 * H);
  assert.deepEqual(sum.lifetimes, [8 * H, 8 * H], "fresh->expired and renewed->expired");
  assert.match(sum.text, /^Claude login, last 7 days\n  2 expiries, 1 stale reading, 3 renewal attempts \(1 renewed\)\n  a login lasted: 8h 00m, 8h 00m/);
  assert.match(sum.text, /login expired/);
  assert.match(sum.text, /renewal attempt: failed \(claude exited 1\)/);
  assert.match(sum.text, /renewal attempt: claude CLI not found/);
  // Only the last seven days show; entries past KEEP_DAYS are pruned on the next write.
  assert.equal(summarize(ev, T + 9 * DAY).lines.length, 0, "older than 7 days: not shown");
  assert.match(summarize([], T).text, /nothing recorded yet/);
  noteReading(dir, { state: "fresh" }, T + (KEEP_DAYS + 1) * DAY);
  assert.equal(readLoginLog(dir).length, 1, "entries older than the keep window are dropped");
  // A broken line is skipped, never an error.
  fs.appendFileSync(logFile(dir), "not json\n");
  assert.equal(readLoginLog(dir).length, 1);
}

// ============================================================ part 2: collector + doctor
const home = path.join(tmp, "home");
const bin = path.join(tmp, "bin");
const cdir = path.join(tmp, "claude-config");     // the FAKE login folder
const stateDir = path.join(tmp, "state");
const outDir = path.join(stateDir, "omarchy", "agent-usage-tabs");
for (const d of [home, bin, cdir, outDir, path.join(tmp, "xdg-runtime")]) fs.mkdirSync(d, { recursive: true });
const stub = (name, body) => { const p = path.join(bin, name); fs.writeFileSync(p, `#!/bin/sh\n${body}\n`); fs.chmodSync(p, 0o755); };
fs.symlinkSync(process.execPath, path.join(bin, "node"));
const credsFile = path.join(cdir, ".credentials.json");
// The fake claude: CLAUDE_FAKE=renew rewrites the FAKE credentials with a later expiry, else it fails.
stub("claude", `if [ "$CLAUDE_FAKE" = renew ]; then printf '{"claudeAiOauth":{"accessToken":"fake-renewed","expiresAt":%s}}' "$CLAUDE_FAKE_EXP" > "${credsFile}"; exit 0; fi\nexit 1`);
stub("omarchy-agent-usage-update", "exit 0");
stub("omarchy-agent-account-list", "echo '[]'");
stub("secret-tool", "exit 1");
stub("notify-send", "exit 0");
for (const c of ["agy", "grok", "opencode", "devin", "kiro-cli", "kilo", "codex", "amp", "gh"]) stub(c, "exit 0");
fs.writeFileSync(path.join(outDir, "live-models.json"), JSON.stringify({ antigravity: { at: Date.now(), models: [] } }));
const fetchStub = path.join(tmp, "fake-fetch.mjs");
fs.writeFileSync(fetchStub, `globalThis.fetch = async (url) => {
  if (!String(url).includes("api.anthropic.com/api/oauth/usage")) return new Response("nope", { status: 404 });
  return new Response(process.env.FAKE_FETCH_BODY || "{}", { status: Number(process.env.FAKE_FETCH_STATUS || 200) });
};
`);
const okBody = JSON.stringify({ five_hour: { utilization: 42, resets_at: "2099-01-01T00:00:00Z" }, seven_day: { utilization: 10, resets_at: "2099-01-01T00:00:00Z" } });
const env = {
  ...process.env, HOME: home, XDG_STATE_HOME: stateDir, XDG_CONFIG_HOME: path.join(tmp, "xdg-config"), XDG_RUNTIME_DIR: path.join(tmp, "xdg-runtime"),
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent", CLAUDE_CONFIG_DIR: cdir, GROK_HOME: path.join(home, ".grok"), AGY_DIR: path.join(tmp, "agy-empty"),
  PATH: bin, CONSTANCE_NO_SYSTEM_PATH: "1", FAKE_FETCH_BODY: okBody,
};
delete env.CONSTANCE_INSTANCE;
const writeCreds = (expiresAt) => fs.writeFileSync(credsFile, JSON.stringify({ claudeAiOauth: { accessToken: "fake-token", expiresAt } }));
// Each run must really read: the 5-minute cache is defeated by aging the last reading.
const ageReading = () => {
  try {
    const f = path.join(outDir, "data.json"), d = JSON.parse(fs.readFileSync(f, "utf8"));
    for (const a of d.agents || []) if (a.id === "claude") a.limitsFetchedAt = 1;
    fs.writeFileSync(f, JSON.stringify(d));
  } catch {}
};
// The 10-minute renewal throttle is moved back so the next expired run may try again.
const ageAttempt = () => fs.writeFileSync(path.join(outDir, "claude-login.json"), JSON.stringify({ at: 1, result: "failed" }));
const collect = (extra = {}) => {
  ageReading();
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(fetchStub).href, path.join(here, "collect.mjs"), "--volume", "0"], { encoding: "utf8", env: { ...env, ...extra }, timeout: 120000 });
  assert.equal(r.status, 0, `collect failed:\n${r.stderr}\n${r.stdout}`);
  return readLoginLog(outDir);
};
const states = (ev) => ev.filter((e) => e.kind === "state").map((e) => e.state);

writeCreds(Date.now() + 3600e3);
let ev = collect();
assert.deepEqual(states(ev), ["fresh"], "1: a good reading logs fresh");
ev = collect({ FAKE_FETCH_STATUS: "500" });
assert.deepEqual(states(ev), ["fresh", "stale"], "2: an HTTP error logs the reading going stale");
ev = collect({ FAKE_FETCH_STATUS: "500" });
assert.deepEqual(states(ev), ["fresh", "stale"], "3: still stale adds nothing");
writeCreds(Date.now() - 60e3);
ev = collect();
assert.deepEqual(states(ev), ["fresh", "stale", "expired"], "4: the login expired");
assert.deepEqual(ev.filter((e) => e.kind === "renewal").map((e) => e.result), ["failed"], "4: the renewal attempt and its outcome");
ageAttempt();
ev = collect({ CLAUDE_FAKE: "renew", CLAUDE_FAKE_EXP: String(Date.now() + 8 * 3600e3) });
assert.deepEqual(ev.filter((e) => e.kind === "renewal").map((e) => e.result), ["failed", "renewed"], "5: the second attempt renewed");
assert.deepEqual(states(ev), ["fresh", "stale", "expired", "fresh"], "5: and the reading is fresh again");
assert.equal(JSON.parse(fs.readFileSync(credsFile, "utf8")).claudeAiOauth.accessToken, "fake-renewed", "only the fake login was renewed (by the fake CLI)");

// doctor shows the last seven days.
const d = spawnSync("node", [path.join(here, "constance.mjs"), "doctor"], { encoding: "utf8", env: { ...env, PATH: `${bin}:${process.env.PATH}` }, timeout: 120000 });
assert.equal(d.status, 0, d.stderr);
assert.match(d.stdout, /Claude login, last 7 days\n  1 expiry, 1 stale reading, 2 renewal attempts \(1 renewed\)\n  a login lasted: \d+m/, d.stdout);
assert.match(d.stdout, /reading went stale/);
assert.match(d.stdout, /login expired/);
assert.match(d.stdout, /renewal attempt: failed \(claude exited 1\)/);
assert.match(d.stdout, /renewal attempt: renewed/);
assert.match(d.stdout, /reading fresh again/);
assert.doesNotMatch(d.stdout, /fake-token|fake-renewed/, "no token in the report");
console.log("claude-login-log: all ok");
