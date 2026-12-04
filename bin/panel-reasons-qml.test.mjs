import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REASONS, reasonFor } from "./constance-reasons.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const qml = fs.readFileSync(path.join(root, "PanelConstanceBoard.qml"), "utf8");
const agentLine = qml.match(/text:\s*job\s*\?[\s\S]*?(?=\n\s*color:)/)?.[0];

assert.ok(agentLine, "agent row text binding exists");
assert.match(agentLine, /modelData\.reason/, "agent row still includes its reason");
assert.match(
  agentLine,
  /typeof\s+modelData\.next\s*===\s*"string"\s*&&\s*modelData\.next\.length\s*>\s*0\s*&&\s*!modelData\.available\s*\?\s*" · "\s*\+\s*modelData\.next\s*:\s*""/,
  "agent row appends a non-empty next step only when unavailable",
);
assert.match(
  agentLine,
  /modelData\.needsSetting[\s\S]*?!\s*\(\s*typeof\s+modelData\.next\s*===\s*"string"\s*&&\s*modelData\.next\.length\s*>\s*0\s*\)/,
  "needsSetting suffix is omitted when a next step is present",
);

const selfClearing = new Set(["held-room", "stale-reading"]);
for (const [key, entry] of Object.entries(REASONS)) {
  assert.equal(typeof entry.reason, "string", `${key} has a reason string`);
  assert.ok(entry.reason.trim().length > 0, `${key} has a non-empty reason`);
  if (entry.next === null) {
    assert.ok(selfClearing.has(key), `${key} is an expected self-clearing state`);
  } else {
    assert.equal(typeof entry.next, "string", `${key} has a next-step string`);
    assert.ok(entry.next.trim().length > 0, `${key} has a non-empty next step`);
  }
  const resolved = reasonFor(key);
  assert.ok(resolved, `${key} resolves through reasonFor()`);
  assert.equal(resolved.reason, entry.reason, `${key} preserves its reason`);
  assert.equal(resolved.next, entry.next, `${key} preserves its next step`);
}

console.log("panel-reasons-qml: tests passed");
