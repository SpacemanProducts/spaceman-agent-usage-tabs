import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { applyLaneCost, applyMaxLanes, applyEffort, ALLOWED } from "./settings-set.mjs";

// constanceLaneCost / constanceMaxLanes / constanceBrainEffort /
// constanceWorkerEffort: the backlog-lane pacing knobs (bin/constance-leverage.mjs,
// constance-ramp.mjs) and the agy effort overrides. Pure-function coverage only;
// HOME just keeps any stray state inside a scratch folder (never the plugin folder).
const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = makeScratchDir("constance-lanes-", { bases: ["/var/tmp", { dir: path.join(here, ".."), prefix: ".cthome.lanes-" }] });
assert.ok(scratch, "no scratch folder outside the Omarchy plugins folder");
process.env.HOME = scratch;
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));

// Both lane/self-merge switches must stay writable from Settings.
assert.ok(ALLOWED.includes("constanceSelfMerge"));
assert.ok(ALLOWED.includes("constanceAutoLand"));

// applyLaneCost: a number 0.01-0.5 stored as a number.
for (const v of ["0.01", "0.25", "0.5"]) {
  const out = applyLaneCost({}, v);
  assert.strictEqual(typeof out.constanceLaneCost, "number");
  assert.strictEqual(out.constanceLaneCost, Number(v));
}
assert.deepEqual(applyLaneCost({ resetSound: true }, "0.25"), { resetSound: true, constanceLaneCost: 0.25 }, "other keys kept");
assert.deepEqual(applyLaneCost({ constanceLaneCost: 0.4 }, "0.25"), { constanceLaneCost: 0.25 }, "overwrites old value");
for (const bad of ["0", "0.6", "abc", "", "-0.1", "1"]) assert.throws(() => applyLaneCost({}, bad), /constanceLaneCost/, `rejects ${JSON.stringify(bad)}`);

// applyMaxLanes: an integer 0-10.
assert.deepEqual(applyMaxLanes({}, "0"), { constanceMaxLanes: 0 }, "0 = no extra lanes is allowed");
assert.deepEqual(applyMaxLanes({}, "10"), { constanceMaxLanes: 10 });
assert.strictEqual(applyMaxLanes({ resetVolume: 5 }, "3").constanceMaxLanes, 3);
assert.strictEqual(applyMaxLanes({ resetVolume: 5 }, "3").resetVolume, 5, "other keys kept");
for (const bad of ["11", "-1", "2.5", "x", ""]) assert.throws(() => applyMaxLanes({}, bad), /constanceMaxLanes/, `rejects ${JSON.stringify(bad)}`);

// applyEffort: trims and lower-cases into a known EFFORTS value; empty deletes.
assert.deepEqual(applyEffort({}, "constanceBrainEffort", "HIGH "), { constanceBrainEffort: "high" }, "trimmed and lower-cased");
assert.deepEqual(applyEffort({ constanceBrainEffort: "low", resetSound: true }, "constanceBrainEffort", "  "), { resetSound: true }, "empty deletes the key, other keys kept");
assert.deepEqual(applyEffort({}, "constanceWorkerEffort", ""), {}, "empty on unset stays empty");
assert.deepEqual(applyEffort({ constanceWorkerEffort: "max" }, "constanceWorkerEffort", "medium"), { constanceWorkerEffort: "medium" });
assert.throws(() => applyEffort({}, "constanceBrainEffort", "turbo"), /constanceBrainEffort/, "rejects unknown effort");
assert.throws(() => applyEffort({}, "constanceWorkerEffort", "turbo"), /constanceWorkerEffort/, "rejects unknown effort on worker key too");

// Inputs are never mutated.
{
  const cur = { constanceLaneCost: 0.4, constanceMaxLanes: 2, constanceBrainEffort: "low", resetSound: true };
  const frozen = JSON.parse(JSON.stringify(cur));
  applyLaneCost(cur, "0.25");
  applyMaxLanes(cur, "5");
  applyEffort(cur, "constanceBrainEffort", "high");
  applyEffort(cur, "constanceBrainEffort", "");
  assert.deepEqual(cur, frozen, "current object untouched by every applier");
}

console.log("tests passed");
