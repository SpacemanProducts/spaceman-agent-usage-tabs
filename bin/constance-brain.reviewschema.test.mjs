// constance-brain.reviewschema: the `jsonSchema` option reaches only antigravity's argv,
// as --json-schema <JSON.stringify(value)> placed before -p; a string schema passes
// through unchanged; null/undefined/"" add no flag; every other brain ignores it.
// Also guards the driverloop call site that passes REVIEW_SCHEMA for review steps.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-brain-rs-"));

const { brainCommand } = await import("./constance-brain.mjs");
const { REVIEW_SCHEMA } = await import("./agy-headless.mjs");

const args = brainCommand({ brain: "antigravity", role: "r", prompt: "p", jsonSchema: REVIEW_SCHEMA }).args;
const flag = args.indexOf("--json-schema");
assert.ok(flag !== -1, "antigravity gets --json-schema");
assert.equal(args[flag + 1], JSON.stringify(REVIEW_SCHEMA));
assert.ok(flag < args.indexOf("-p"), "--json-schema comes before -p");

// A string schema passes through unchanged.
const str = '{"type":"object"}';
const strArgs = brainCommand({ brain: "antigravity", role: "r", prompt: "p", jsonSchema: str }).args;
assert.equal(strArgs[strArgs.indexOf("--json-schema") + 1], str);

// null / undefined / "" add no --json-schema.
for (const v of [null, undefined, ""]) {
  const a = brainCommand({ brain: "antigravity", role: "r", prompt: "p", jsonSchema: v }).args;
  assert.ok(!a.includes("--json-schema"), `jsonSchema ${String(v)} adds no flag`);
}

// Other brains never emit the flag even when asked.
for (const b of ["claude", "codex", "grok", "copilot"]) {
  const a = brainCommand({ brain: b, role: "r", prompt: "p", jsonSchema: REVIEW_SCHEMA }).args;
  assert.ok(!a.includes("--json-schema"), `${b} has no --json-schema`);
}

// The driverloop passes the review schema only for review steps.
const driver = fs.readFileSync(new URL("./constance-driverloop.mjs", import.meta.url), "utf8");
assert.ok(driver.includes('jsonSchema: kind === "review" ? REVIEW_SCHEMA : undefined'),
  "driverloop wires jsonSchema: kind === \"review\" ? REVIEW_SCHEMA : undefined");

console.log("constance-brain.reviewschema.test.mjs ok");
