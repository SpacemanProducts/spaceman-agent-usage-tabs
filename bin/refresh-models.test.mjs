import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expireLive, runCollect } from "./refresh-models.mjs";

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

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
console.log("refresh-models: tests passed");
