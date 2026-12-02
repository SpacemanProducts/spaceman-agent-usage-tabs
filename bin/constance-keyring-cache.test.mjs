// constance-keyring-cache.test.mjs — judgeAll's keyring-login probe is cached
// for 60 s in a small JSON file in the Constance state dir, so the separate
// CLI processes behind each status read don't each run secret-tool. The cache
// key carries the keyring settings, so changing constanceKeyringLogin or
// constanceKeyringAgents misses it and re-probes.
//
// Isolation: a mktemp fake HOME via makeScratchDir, XDG_STATE_HOME removed so
// stateDir() resolves under the fake home, and an injected fake `keyringRun`
// — the real keyring/secret-tool is never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { judgeAll } from "./constance-agents.mjs";
import { sandboxProblem } from "./constance-sandbox.mjs";
import { makeScratchDir } from "./scratch-root.mjs";

const scratch = makeScratchDir("constance-keyring-cache-");
assert.ok(scratch, "makeScratchDir gave a folder");
const home = path.join(scratch, "home");
fs.mkdirSync(home, { recursive: true });

const savedEnv = {};
for (const k of ["HOME", "XDG_STATE_HOME"]) savedEnv[k] = process.env[k];
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;

const t0 = Date.UTC(2026, 11, 2, 12);
const data = {
  generatedAt: t0 - 60e3,
  agents: [{ id: "copilot", name: "Copilot", installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }] }],
};
let calls = 0;
const run = () => { calls++; return "fake-secret\n"; };
const opts = (over = {}) => ({
  sandbox: (id) => sandboxProblem(id, []),
  keyringAgents: [],
  keyringLogin: { copilot: true },
  keyringRun: run,
  pauses: {},
  ...over,
});

try {
  judgeAll(data, t0, opts());
  assert.equal(calls, 1, "first judgeAll probes once");

  judgeAll(data, t0 + 30e3, opts());
  assert.equal(calls, 1, "a second judgeAll within 60 s reuses the cached probe");

  judgeAll(data, t0 + 61e3, opts());
  assert.equal(calls, 2, "after 61 s the probe runs again");

  judgeAll(data, t0 + 62e3, opts({ keyringAgents: ["copilot"] }));
  assert.equal(calls, 3, "changing constanceKeyringAgents misses the cache");

  judgeAll(data, t0 + 63e3, opts({ keyringLogin: { copilot: true, cursor: true } }));
  assert.equal(calls, 4, "changing constanceKeyringLogin misses the cache");

  // The just-written entries are still fresh, so going back to the first
  // settings combination hits the cache written moments ago — no new probe.
  judgeAll(data, t0 + 63e3, opts());
  assert.equal(calls, 4, "returning to earlier settings reuses their fresh cache entry");

  const cacheFile = path.join(home, ".local/state/omarchy/agent-usage-tabs/constance/keyring-probe-cache.json");
  assert.ok(fs.existsSync(cacheFile), "the cache is a JSON file in the Constance state dir");
  const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.ok(Object.keys(cache).length > 0, "the cache file holds probe entries");
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log("constance-keyring-cache: tests passed");
