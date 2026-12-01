import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// End-to-end check of bin/collect.mjs in a fully fake HOME: first with every
// agent's data missing, then again with the same files present but corrupt
// (truncated JSON, binary garbage, empty files, valid JSON of the wrong
// types). Both runs must exit 0 without hanging, write a valid data.json,
// keep every installed agent's tab, and show missing data as calm status
// text — never a number the collector didn't actually read.
//
// Nothing real is touched:
//   - HOME points inside a fresh fs.mkdtempSync dir and XDG_STATE_HOME is
//     unset, so collector state lands under the fake HOME. XDG_CONFIG_HOME,
//     XDG_CACHE_HOME, XDG_DATA_HOME and XDG_RUNTIME_DIR also point inside it.
//   - PATH is a private stub dir (plus a node symlink). The stubs shadow the
//     real helpers collect.mjs shells out to, and a NODE_OPTIONS preload hides
//     /usr/bin and /usr/local/bin executables from collect.mjs's install check
//     (collect.mjs appends those dirs itself), so the run is offline and
//     deterministic on any machine:
//       agy                          -> exits 0 silently ("installed", no login,
//                                      `agy models` never does real work)
//       omarchy-agent-usage-update   -> no-op (our planted records stay put)
//       omarchy-agent-account-list   -> prints [] (no accounts, no keyring)
//       notify-send                  -> no-op (no desktop notifications)
//       secret-tool                  -> exits 1 (keyring always empty; the bus
//                                      address is dead anyway)
//   - AGY_RESETS_URL points at a closed localhost port; every other endpoint
//     is only reached with a readable credential, and no credential file
//     parses, so no fetch ever leaves the machine.
//   - CLAUDE_CONFIG_DIR, GROK_HOME and AGY_DIR point inside the fake HOME.
// Every file the test creates lives under the mkdtemp dir, which is removed
// in a finally block.

const here = path.dirname(fileURLToPath(import.meta.url));
const COLLECT = path.join(here, "collect.mjs");
const CORE_IDS = ["claude", "antigravity", "grok", "codex", "copilot", "cursor",
  "opencode", "kimi", "kiro", "devin", "amp", "kilo", "freebuff"];

const STUBS = {
  agy: "#!/bin/sh\nexit 0\n",
  "omarchy-agent-usage-update": "#!/bin/sh\nexit 0\n",
  "omarchy-agent-account-list": "#!/bin/sh\necho '[]'\n",
  "notify-send": "#!/bin/sh\nexit 0\n",
  "secret-tool": "#!/bin/sh\nexit 1\n",
};

function makeWorld(tag) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-collect-${tag}-`));
  const dirs = {
    home: path.join(tmp, "home"),
    state: path.join(tmp, "home", ".local", "state"), // XDG_STATE_HOME is unset, so collector state lives under the fake HOME
    config: path.join(tmp, "xdg-config"),     // XDG_CONFIG_HOME
    cache: path.join(tmp, "xdg-cache"),       // XDG_CACHE_HOME
    data: path.join(tmp, "xdg-data"),         // XDG_DATA_HOME (kilo/opencode dbs)
    runtime: path.join(tmp, "xdg-runtime"),
    stub: path.join(tmp, "stub-bin"),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    const p = path.join(dirs.stub, name);
    fs.writeFileSync(p, body, { mode: 0o755 });
  }
  fs.symlinkSync(process.execPath, path.join(dirs.stub, "node"));

  // collect.mjs always appends /usr/local/bin and /usr/bin to its own PATH, so
  // this preload hides executables there from its install check; only stubs count.
  const fsGuard = path.join(tmp, "hide-system-executables.mjs");
  fs.writeFileSync(fsGuard, `import fs from "node:fs";
const realAccessSync = fs.accessSync;
fs.accessSync = function accessSync(p, mode) {
  const file = String(p);
  if (typeof mode === "number" && (mode & fs.constants.X_OK) && (file.startsWith("/usr/bin/") || file.startsWith("/usr/local/bin/"))) {
    const e = new Error(\`ENOENT: no such file or directory, access '\${file}'\`);
    e.code = "ENOENT";
    throw e;
  }
  return realAccessSync.apply(this, arguments);
};
`);

  const env = {
    ...process.env,
    HOME: dirs.home,
    XDG_CONFIG_HOME: dirs.config,
    XDG_CACHE_HOME: dirs.cache,
    XDG_DATA_HOME: dirs.data,
    XDG_RUNTIME_DIR: dirs.runtime,
    PATH: dirs.stub,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import ${pathToFileURL(fsGuard).href}`].filter(Boolean).join(" "),
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
    CLAUDE_CONFIG_DIR: path.join(dirs.home, ".claude"),
    GROK_HOME: path.join(dirs.home, ".grok"),
    AGY_DIR: path.join(dirs.home, ".gemini", "antigravity-cli"),
    AGY_RESETS_URL: "http://127.0.0.1:1/",   // closed port: even a surprise reset can't reach the network
    DISPLAY: "",
    WAYLAND_DISPLAY: "",
  };
  delete env.XDG_STATE_HOME;
  return { tmp, dirs, env };
}

function runCollect(env) {
  // 240 s like collect.test.mjs: the collector's own child calls are all
  // stubbed or have internal timeouts, so a hang means a real bug.
  return spawnSync(process.execPath, [COLLECT], { encoding: "utf8", env, timeout: 240000 });
}

function outDirOf(dirs) { return path.join(dirs.state, "omarchy", "agent-usage-tabs"); }

function checkData(data, label) {
  assert.equal(data.schemaVersion, 1, `${label}: schemaVersion`);
  assert.ok(Number.isFinite(data.generatedAt), `${label}: generatedAt`);
  assert.ok(Array.isArray(data.agents) && data.agents.length > 0, `${label}: agents emitted`);

  const ids = data.agents.map((a) => a.id);
  for (const id of CORE_IDS) assert.ok(ids.includes(id), `${label}: ${id} keeps its tab slot`);

  for (const a of data.agents) {
    assert.equal(typeof a.id, "string", `${label}: agent id`);
    assert.equal(typeof a.name, "string", `${label}: ${a.id} name`);
    assert.equal(typeof a.installed, "boolean", `${label}: ${a.id} installed flag`);
    assert.equal(typeof a.status, "string", `${label}: ${a.id} status is calm text`);
    assert.ok(!/undefined|NaN/.test(a.status || ""), `${label}: ${a.id} status has no leaked internals`);
    assert.ok(Array.isArray(a.limits), `${label}: ${a.id} limits is a list`);
    assert.ok(Array.isArray(a.models), `${label}: ${a.id} models is a list`);
    assert.ok(Array.isArray(a.days), `${label}: ${a.id} days is a list`);
    for (const l of a.limits) {
      assert.ok(Number.isFinite(l.percent) && l.percent >= 0 && l.percent <= 1,
        `${label}: ${a.id} limit percent is a real clamped number`);
    }
  }

  // The stubbed `agy` makes antigravity the one installed agent on any
  // machine; it must keep its tab and still report a status line.
  const installed = data.agents.filter((a) => a.installed);
  assert.ok(installed.length >= 1, `${label}: at least one agent counts as installed`);
  const agy = data.agents.find((a) => a.id === "antigravity");
  assert.equal(agy.installed, true, `${label}: stubbed agy counts as installed`);
  assert.ok(agy.status.length > 0, `${label}: signed-out agy still reports a status line`);

  // Nothing readable means nothing to meter: no agent may show a limit the
  // collector didn't get from a real payload.
  assert.ok(data.agents.every((a) => a.limits.length === 0),
    `${label}: no credentials and no readable records means zero meters`);
}

function readData(dirs) {
  return JSON.parse(fs.readFileSync(path.join(outDirOf(dirs), "data.json"), "utf8"));
}

// ---------------------------------------------------------------- run A: missing
function runMissing() {
  const { tmp, dirs, env } = makeWorld("missing");
  try {
    const r = runCollect(env);
    assert.equal(r.status, 0, `missing-data run failed:\n${r.stderr}\n${r.stdout}`);
    assert.ok(fs.existsSync(path.join(outDirOf(dirs), "data.json")), "missing-data run wrote data.json");
    checkData(readData(dirs), "missing");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --------------------------------------------------------------- run B: corrupt
// Same layout as run A, but every file a real install would have is present
// and unusable. Flavors rotate so truncated JSON, binary garbage, empty files
// and wrong-typed JSON all get exercised. Only files under the fake HOME and
// fake XDG dirs are written; the Omarchy usage records live under
// <state>/omarchy/agents/usage/<builtin>.json.
const TRUNC = '{"limits": [{"title": "Gemini';
const NULLS = '{"limits":null,"recentDays":null,"modelUsage":null,"tierLabel":null,"ready":null}';
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x7b, 0x22, 0x6c]);

// [path relative to world root, contents] — "home/..." is under dirs.home,
// "state/..." under dirs.state, "data/..." under dirs.data.
function corruptFiles(dirs) {
  const home = dirs.home, state = dirs.state, data = dirs.data;
  const usage = path.join(state, "omarchy", "agents", "usage");
  const accounts = path.join(state, "omarchy", "agents", "accounts");
  const out = outDirOf(dirs);
  const agyDir = path.join(home, ".gemini", "antigravity-cli");
  return [
    // Claude: credentials and a transcript
    [path.join(home, ".claude", ".credentials.json"), '{"claudeAiOauth":{"accessTok'],
    [path.join(home, ".claude", "projects", "-fake", "proj.jsonl"), BINARY],
    // Grok: auth, settings cache, log tail
    [path.join(home, ".grok", "auth.json"), BINARY],
    [path.join(home, ".grok", "settings_cache.json"), '{"payload":42}'],
    [path.join(home, ".grok", "logs", "unified.jsonl"), '{"ts":"2026-11-2'],
    // Antigravity: oauth token file and a transcript
    [path.join(agyDir, "antigravity-oauth-token"), '{"token":{"access_token":"x'],
    [path.join(agyDir, "brain", "conv1", ".system_generated", "logs", "transcript.jsonl"), BINARY],
    // Local usage stores (XDG data home) and misc agent homes
    [path.join(data, "kilo", "kilo.db"), BINARY],
    [path.join(data, "opencode", "opencode.db"), BINARY],
    [path.join(home, ".config", "manicode", "run-state.json"), '{"chats":['],
    [path.join(home, ".kimi-code", "state.json"), BINARY],
    [path.join(home, ".qwen", "usage.json"), ''],
    [path.join(home, ".dsh", "state.json"), BINARY],
    [path.join(home, ".minimax", "state.json"), '{"sessions":'],
    // Omarchy's own per-agent usage records, one corrupt flavor each
    [path.join(usage, "agy.json"), TRUNC],
    [path.join(usage, "grok.json"), BINARY],
    [path.join(usage, "codex.json"), ""],
    [path.join(usage, "copilot.json"), NULLS],
    [path.join(usage, "cursor.json"), TRUNC],
    [path.join(usage, "opencode.json"), BINARY],
    [path.join(usage, "kimi.json"), ""],
    [path.join(usage, "devin.json"), NULLS],
    [path.join(usage, "qwen.json"), TRUNC],
    [path.join(usage, "vibe.json"), BINARY],
    [path.join(usage, "deepseek.json"), ""],
    [path.join(usage, "minimax.json"), NULLS],
    // Omarchy account registry entries
    [path.join(accounts, "grok.json"), BINARY],
    [path.join(accounts, "claude.json"), '{"accounts":['],
    [path.join(accounts, "codex.json"), ""],
    // The collector's own state files, corrupt too (prev data.json, caches,
    // alert/reset/handoff memory, settings)
    [path.join(out, "data.json"), '{"schemaVersion":1,"agents":['],
    [path.join(out, "settings.json"), '{"hiddenAgents":'],
    [path.join(out, "live-models.json"), "{not json"],
    [path.join(out, "plan-info.json"), BINARY],
    [path.join(out, "notified.json"), "[1,2,"],
    [path.join(out, "reset-fired.json"), '{"claude":'],
    [path.join(out, "handoff-fired.json"), BINARY],
    [path.join(out, "agent-logins.json"), '{"seen":'],
    [path.join(out, "agent-installs.json"), ""],
    [path.join(out, "history.json"), '{"schemaVersion":1,"days":{"2026-11-2'],
    [path.join(out, "diag-state.json"), BINARY],
    [path.join(out, "collector.log"), Buffer.from([0x00, 0xff, 0xfe, 0x41])],
  ];
}

function runCorrupt() {
  const { tmp, dirs, env } = makeWorld("corrupt");
  try {
    for (const [p, contents] of corruptFiles(dirs)) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, contents);
    }
    const r = runCollect(env);
    assert.equal(r.status, 0, `corrupt-data run failed:\n${r.stderr}\n${r.stdout}`);
    assert.ok(fs.existsSync(path.join(outDirOf(dirs), "data.json")), "corrupt-data run wrote data.json");
    checkData(readData(dirs), "corrupt");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ------------------------------------------------- BUG regressions (fixed)
// These were '// BUG:' notes against fromBuiltin() in bin/collect.mjs:
//   1. It trusted the Omarchy usage record's types: "recentDays": 5 crashed
//      the `for...of` and "limits": "oops" crashed `.filter`, so one
//      parseable-but-wrong record exited 1 with no data.json at all.
//   2. A parseable record whose fields are all null/empty still yielded
//      `days` = seven zero-token entries and `hasTokens: true` — a fabricated
//      "0 used" the source never reported (honest-data rule).
// Fixed: wrong-typed fields count as missing, and a record with no real
// numbers emits no day rows. Only antigravity is guaranteed installed in
// this fake world (the `agy` stub), so agy.json carries each bad record.

const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function runBuiltinRecords() {
  const { tmp, dirs, env } = makeWorld("builtin-record");
  try {
    const file = path.join(dirs.state, "omarchy", "agents", "usage", "agy.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const collect = (record) => {
      fs.writeFileSync(file, typeof record === "string" ? record : JSON.stringify(record));
      const r = runCollect(env);
      assert.equal(r.status, 0, `builtin-record run failed:\n${r.stderr}\n${r.stdout}`);
      assert.ok(fs.existsSync(path.join(outDirOf(dirs), "data.json")), "builtin-record run wrote data.json");
      return readData(dirs);
    };
    const agy = (data) => data.agents.find((a) => a.id === "antigravity");

    // Every field the wrong type from the bug report: used to exit 1.
    let data = collect({ limits: "oops", recentDays: 5, modelUsage: "x", tierLabel: 42, ready: null });
    checkData(data, "wrong-types");
    assert.deepEqual(agy(data).limits, [], "wrong-typed limits count as missing");
    assert.deepEqual(agy(data).days, [], "wrong-typed recentDays means no day rows");
    assert.equal(agy(data).hasTokens, false, "no real numbers: no fabricated zero-usage week");

    // A record with no real numbers at all (the NULLS shape) must not
    // fabricate a zero-usage week either.
    data = collect(NULLS);
    checkData(data, "null-fields");
    assert.equal(agy(data).hasTokens, false, "an empty record must not fabricate a zero-usage week");
    assert.deepEqual(agy(data).days, [], "no recentDays in the record means no day rows");

    // Wrong-typed fields count as missing, not the whole record: a valid
    // recentDays still produces its days while bad limits/models stay empty.
    data = collect({
      limits: "oops",
      recentDays: [{ date: dayKey(Date.now()), messageCount: 3 }],
      modelUsage: "x",
      tierLabel: "Pro",
      ready: true,
    });
    checkData(data, "mixed-types");
    assert.deepEqual(agy(data).limits, [], "bad limits still missing beside good days");
    assert.equal(agy(data).days.length, 7, "a real recentDays entry still yields the 7-day series");
    assert.equal(agy(data).today, 3);
    assert.equal(agy(data).hasTokens, true, "real numbers still show as tokens");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

runMissing();
runCorrupt();
runBuiltinRecords();
console.log("e2e collect missing/corrupt: passed");
