// recordModel: the job log's model is the job's own model, else the launch
// option's pick, trimmed; blank/non-string/missing means null (unknown).
// Also greps launchJob's source so the appendRecord call keeps passing it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { recordModel } = await import("./constance-handouts.mjs");

assert.equal(recordModel({ model: "m1" }, { model: "pin" }), "m1");
assert.equal(recordModel({ model: "  " }, { model: " pin " }), "pin");
assert.equal(recordModel({}, {}), null);
assert.equal(recordModel(null, undefined), null);
assert.equal(recordModel({ model: 5 }, { model: null }), null);

// launchJob must hand the model to jobRecord via appendRecord.
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "constance-handouts.mjs"), "utf8");
const launch = src.match(/export function launchJob\(job[\s\S]*?\n\}/);
assert.ok(launch, "launchJob not found");
assert.match(launch[0], /model:\s*recordModel\(job,\s*lopts\)/);

console.log("constance-handouts.joblogmodel: ok");
