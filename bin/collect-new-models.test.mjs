import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const COLLECT = path.join(here, "collect.mjs");

function runCollector(models, seen) {
  const dir = makeScratchDir("collect-new-models-", { bases: [os.tmpdir()] });
  assert.ok(dir, "scratch directory is available outside watched plugin folders");
  try {
    const home = path.join(dir, "home");
    const xdg = path.join(dir, "xdg");
    const outDir = path.join(xdg, "omarchy", "agent-usage-tabs");
    const fakeBin = path.join(dir, "bin");
    const runtime = path.join(dir, "runtime");
    for (const p of [path.join(home, ".claude"), outDir, fakeBin, runtime]) {
      fs.mkdirSync(p, { recursive: true });
    }

    for (const [name, body] of Object.entries({
      "agy": "#!/bin/sh\nexit 0\n",
      "omarchy-agent-usage-update": "#!/bin/sh\nexit 0\n",
      "omarchy-agent-account-list": "#!/bin/sh\necho '[]'\n",
      "secret-tool": "#!/bin/sh\nexit 1\n",
      "notify-send": "#!/bin/sh\nexit 0\n",
    })) {
      fs.writeFileSync(path.join(fakeBin, name), body, { mode: 0o755 });
    }
    fs.symlinkSync(process.execPath, path.join(fakeBin, "node"));

    const cache = { antigravity: { at: Date.now(), models } };
    if (seen) cache.seen = { antigravity: seen };
    fs.writeFileSync(path.join(outDir, "live-models.json"), JSON.stringify(cache));

    const env = {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: xdg,
      XDG_CONFIG_HOME: path.join(dir, "xdg-config"),
      XDG_DATA_HOME: path.join(dir, "xdg-data"),
      XDG_CACHE_HOME: path.join(dir, "xdg-cache"),
      XDG_RUNTIME_DIR: runtime,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
      GROK_HOME: path.join(home, ".grok"),
      AGY_DIR: path.join(dir, "agy-home"),
      PATH: fakeBin,
      CONSTANCE_NO_SYSTEM_PATH: "1",
    };
    const result = spawnSync(process.execPath, [COLLECT, "--notify", "101", "--volume", "0"], {
      encoding: "utf8", env, timeout: 240000,
    });
    assert.equal(result.status, 0, `collect.mjs failed:\n${result.stderr}\n${result.stdout}`);
    const data = JSON.parse(fs.readFileSync(path.join(outDir, "data.json"), "utf8"));
    return data.agents.find((agent) => agent.id === "antigravity");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const newId = "gemini-unlisted-collect-test";
const newModel = { id: newId, name: "Gemini Unlisted Test" };

{
  const agent = runCollector([newModel]);
  assert.equal(agent.newModels, 1, "an unclaimed, unseen live id is reported");
  assert.equal(agent.models.find((model) => model.id === newId)?.isNew, true, "the live row keeps isNew");
}

{
  const agent = runCollector([newModel], [newId]);
  assert.equal(agent.newModels, undefined, "a seen live id has no newModels count");
  assert.equal(agent.models.find((model) => model.id === newId)?.isNew, undefined, "a seen live row is normal");
}

{
  const agent = runCollector([{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }]);
  assert.equal(agent.newModels, undefined, "a list fully claimed by models.json has no count");
  assert.ok(agent.models.every((model) => model.isNew !== true), "known live rows are not new");
}

console.log("collect-new-models: tests passed");
