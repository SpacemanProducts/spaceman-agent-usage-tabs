import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// collect.mjs is the orchestrator: it runs every collector, merges Omarchy's
// builtin records, detects resets and writes data.json. It is exercised once,
// end to end, inside a scratch HOME/XDG_STATE_HOME with credentials cut off:
//   - PATH holds only a stub bin dir (with `node` symlinked in for the
//     collector's own `node` spawns), so no agent CLI resolves — not even
//     agy, which does live in /usr/bin on Omarchy: collect.mjs only falls
//     back to the system dirs when PATH is unset or empty.
//   - DBUS_SESSION_BUS_ADDRESS and XDG_RUNTIME_DIR are dead, so `secret-tool`
//     can never return the real agy keyring entry.
//   - GROK_HOME/AGY_DIR/CLAUDE_CONFIG_DIR point at empty dirs.
//   - live-models.json is pre-seeded fresh so `agy models` is never spawned.
// The run must exit 0 and still emit every agent slot with the documented shape.
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "collect-test-"));
const home = path.join(tmp, "home");
const xdg = path.join(tmp, "xdg");
const stubBin = path.join(tmp, "bin");
const outDir = path.join(xdg, "omarchy", "agent-usage-tabs");
fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(stubBin, { recursive: true });
fs.mkdirSync(path.join(tmp, "xdg-runtime"), { recursive: true });
fs.symlinkSync(process.execPath, path.join(stubBin, "node"));
fs.writeFileSync(path.join(outDir, "live-models.json"),
  JSON.stringify({ antigravity: { at: Date.now(), models: [{ id: "m", name: "M" }] } }));

const env = {
  ...process.env,
  HOME: home,
  XDG_STATE_HOME: xdg,
  XDG_RUNTIME_DIR: path.join(tmp, "xdg-runtime"),
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
  CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
  GROK_HOME: path.join(home, ".grok"),
  AGY_DIR: path.join(tmp, "agy-home"),
  PATH: stubBin,
  CONSTANCE_NO_SYSTEM_PATH: "1",
};
const r = spawnSync(process.execPath, [path.join(here, "collect.mjs")], { encoding: "utf8", env, timeout: 240000 });
assert.equal(r.status, 0, `collect.mjs failed:\n${r.stderr}\n${r.stdout}`);

const data = JSON.parse(fs.readFileSync(path.join(outDir, "data.json"), "utf8"));
assert.equal(data.schemaVersion, 1);
assert.ok(Number.isFinite(data.generatedAt));
assert.ok(Array.isArray(data.agents) && data.agents.length > 0, "agents array emitted");

const ids = data.agents.map((a) => a.id);
for (const id of ["claude", "antigravity", "grok", "codex", "copilot", "cursor"])
  assert.ok(ids.includes(id), `${id} keeps its tab slot even with nothing installed`);

for (const a of data.agents) {
  assert.equal(typeof a.id, "string"); assert.equal(typeof a.name, "string");
  assert.equal(typeof a.installed, "boolean");
  assert.ok(Array.isArray(a.limits), `${a.id}: limits is a list`);
  assert.ok(Array.isArray(a.models), `${a.id}: models is a list`);
  assert.ok(Array.isArray(a.days), `${a.id}: days is a list`);
}

// No stub for opencode (or anything else): the real /usr/bin/opencode must not
// be found — that binary can hang a collect run (job 1492).
const opencode = data.agents.find((a) => a.id === "opencode");
assert.equal(opencode.installed, false, "opencode is not installed: no stub, and /usr/bin is not on PATH");
assert.equal(opencode.status, "Not installed");

assert.ok(data.agents.every((a) => a.installed === false), "no agent's CLI resolves inside the stub PATH");
assert.ok(data.agents.every((a) => a.limits.length === 0), "no credentials means no fabricated meters");

// pathDirs() is the seam this fix lives behind. Importing collect.mjs runs
// the collector once more in the same scratch env (proven safe above); the
// probe prints the dir lists as JSON on the last stdout line.
const collectUrl = new URL("./collect.mjs", import.meta.url).href;
const probe = spawnSync(process.execPath, ["--input-type=module", "-e",
  `import(${JSON.stringify(collectUrl)}).then((m) => {` +
  `const stub = ${JSON.stringify(stubBin)};` +
  `console.log(JSON.stringify({ scrubbed: m.pathDirs({ PATH: stub, CONSTANCE_NO_SYSTEM_PATH: "1" }), normal: m.pathDirs({ PATH: stub }), empty: m.pathDirs({ PATH: "" }) }));` +
  `});`],
  { encoding: "utf8", env, timeout: 240000 });
assert.equal(probe.status, 0, `pathDirs probe failed:\n${probe.stderr}\n${probe.stdout}`);
const dirs = JSON.parse(probe.stdout.trim().split("\n").pop());
assert.ok(dirs.scrubbed.includes(stubBin), "a scrubbed PATH is kept");
assert.ok(!dirs.scrubbed.includes("/usr/bin") && !dirs.scrubbed.includes("/usr/local/bin"),
  `scrubbed PATH must not regain the system dirs: ${JSON.stringify(dirs.scrubbed)}`);
assert.ok(dirs.normal.includes("/usr/bin") && dirs.normal.includes("/usr/local/bin"),
  "without the test opt-out a short PATH still reaches the system dirs");
assert.ok(dirs.empty.includes("/usr/bin") && dirs.empty.includes("/usr/local/bin"),
  "an unset/empty PATH still falls back to the system dirs");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("collect: smoke test passed");
