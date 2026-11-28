// An early limit reset (the owner used one) lifts the wall: she picks the goal up on the next
// current reading instead of waiting for the time Claude stated. Real driver, fake agents.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";
import { wallLifted } from "./constance-wall.mjs";

// Proof only: no snapshot, an older or unsure reading, or no real drop keeps the wall.
const wall = { at: 1000, until: 9e12, seen: [{ title: "Session", percent: 0.95 }] };
const low = { limits: [{ title: "Session", percent: 0 }] };
assert.equal(wallLifted(wall, low, 2000), true);
assert.equal(wallLifted(wall, low, 900), false, "a reading from before the hit");
assert.equal(wallLifted(wall, { ...low, unsure: "cached" }, 2000), false);
assert.equal(wallLifted(wall, { limits: [{ title: "Session", percent: 0.9 }] }, 2000), false, "no drop");
assert.equal(wallLifted({ ...wall, seen: undefined }, low, 2000), false, "an old wall.json");
assert.equal(wallLifted({ ...wall, seen: [{ title: "Session", percent: 0.2 }] }, low, 2000), false, "that window wasn't the wall");

const { root, bin, repo, state, env, run, status, until, writeData } = makeWorld("constance-earlyreset-");
env.CONSTANCE_WAIT_TICK_MS = "200";
const dir = path.join(state, "omarchy/agent-usage-tabs/constance");
const calls = path.join(root, "calls.txt");
const count = () => { try { return fs.readFileSync(calls, "utf8").length; } catch { return 0; } };
// Fake Constance: hits the 5-hour limit first, then works.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo -n x >> "${calls}"
if [[ $(wc -c < "${calls}") == 1 ]]; then echo "You've hit your 5-hour limit · resets $(date -d '+3 hours' '+%-I:%M%P')"; exit 1; fi
sleep 600
`, { mode: 0o755 });

try {
  writeData(0.85);
  const r = run("start", "--goal", "1. add one", "--dir", repo);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(await until(() => status().goal.status === "paused", 60000), "the limit hit pauses her");
  assert.ok(fs.existsSync(path.join(dir, "wall.json")), "the wall is written");
  writeData(0); // the owner used a reset
  assert.ok(await until(() => count() >= 2, 150000), "she picks the goal up without waiting for the stated time");
  assert.equal(status().goal.status, "running");
  assert.ok(!fs.existsSync(path.join(dir, "wall.json")), "the wall is gone");
  console.log("constance-driverloop.earlyreset: ok");
} finally {
  run("stop");
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
