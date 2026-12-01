// PanelConstanceBoard.qml agent row: needsSetting must never print the raw
// settings key (constanceKeyringAgents / constanceClaudeWorker). When judge()
// supplies needsSetting.label the reason already names the exact switch, so
// the row appends nothing; without a label it appends "turn it on in Settings".
import assert from "node:assert/strict";
import fs from "node:fs";

const qml = fs.readFileSync(new URL("../PanelConstanceBoard.qml", import.meta.url), "utf8");

// The raw key must never reach the row text — the old line concatenated
// " · needs " + modelData.needsSetting.setting + " in settings".
assert.ok(!qml.includes("needsSetting.setting"), "the row still concatenates the raw settings key");
assert.ok(!/needs\s*"\s*\+\s*modelData\.needsSetting/.test(qml), "the row still builds a 'needs <key>' suffix");

// The new behavior keys off needsSetting.label.
assert.ok(qml.includes("needsSetting.label"), "the row does not reference needsSetting.label");
assert.ok(qml.includes("turn it on in Settings"), "the no-label fallback text is missing");

// Sanity: the suffix still only appears inside the agent row's cWhat text.
const row = qml.slice(qml.indexOf("id: cWhat"), qml.indexOf("color: job ? root.foreground : root.dim", qml.indexOf("id: cWhat")));
assert.ok(row.includes("needsSetting"), "the agent row lost its needsSetting handling");

console.log("panel-needsetting-label: tests passed");
