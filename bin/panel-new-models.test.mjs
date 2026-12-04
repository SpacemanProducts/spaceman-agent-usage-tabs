// PanelAgentDetail.qml shows one calm "New models available: press Refresh"
// caption in the MODELS section when the collector reports models the
// models.json list doesn't know yet (isNew rows, or an agent.newModels
// count). This test reads the QML as text, pulls the count logic out of the
// newModelsCount binding and runs it against fake agents, and checks the
// caption's visible gate.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const qml = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../PanelAgentDetail.qml"), "utf8");

// The exact caption text exists once.
const caption = 'New models available: press Refresh';
assert.equal(qml.split(caption).length - 1, 1, "caption text appears exactly once");

// Extract the count logic from the modelsSection newModelsCount binding.
const countMatch = qml.match(/newModelsCount:\s*\{([\s\S]*?)\n {4}\}/);
assert.ok(countMatch, "newModelsCount binding block exists");
const countBody = countMatch[1];
assert.match(countBody, /newModels/, "count reads agent.newModels");
assert.match(countBody, /isNew === true/, "count reads row.isNew === true");
const count = new Function("root", `return (() => {${countBody}\n})()`);

// The caption's visible gate requires showDetail and a positive count.
const captionIdx = qml.indexOf(caption);
assert.ok(captionIdx > 0, "caption text exists");
const blockStart = qml.lastIndexOf("Text {", captionIdx);
const blockEnd = qml.indexOf("\n    }", captionIdx);
const captionBlock = qml.slice(blockStart, blockEnd);
const visibleLine = captionBlock.match(/visible:[^\n]*/)?.[0];
assert.ok(visibleLine, "caption Text has a visible binding");
assert.match(visibleLine, /root\.showDetail/, "gate requires root.showDetail");
assert.match(visibleLine, /newModelsCount\s*>\s*0/, "gate requires newModelsCount > 0");

// Count behaviour, driven through the extracted logic.
assert.equal(count({ agent: null }), 0, "no agent -> 0");
assert.equal(count({ agent: {} }), 0, "agent without models or newModels -> 0");
assert.equal(count({ agent: { newModels: 3 } }), 3, "numeric newModels wins");
assert.equal(count({ agent: { newModels: "2", models: [{ isNew: true }] } }), 2, "numeric-string newModels still wins");
assert.equal(
  count({ agent: { models: [{ isNew: true }, { isNew: true }, { isNew: false }, {}, { name: "x" }] } }),
  2,
  "isNew rows are counted",
);
// Ordinary list: no isNew anywhere -> the gate would be false.
assert.equal(
  count({ agent: { models: [{ name: "a" }, { name: "b", state: "used" }] } }),
  0,
  "rows without isNew -> 0",
);
assert.equal(count({ agent: { models: [] } }), 0, "empty models -> 0");
assert.equal(count({ agent: { models: null, newModels: 1 } }), 1, "newModels count still works without models rows");

console.log("panel-new-models: tests passed");
