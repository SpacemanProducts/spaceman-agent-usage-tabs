// Panel.qml must tell KeyboardPanel when it may yield: the root KeyboardPanel
// block carries one `yielding:` binding that names both dialog processes
// (folderBrowser, nameAsker) so the panel doesn't hold keyboard focus while
// zenity is open. Guards the wiring; the QML side lives in Panel.qml.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const panel = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../Panel.qml"), "utf8");
const panelStart = panel.indexOf("KeyboardPanel {");
assert.ok(panelStart >= 0, "Panel.qml has a KeyboardPanel root block");

// Both dialogs are real Process objects with those ids.
assert.match(panel, /Process\s*\{\s*id:\s*folderBrowser\b/, "Process id folderBrowser exists");
assert.match(panel, /Process\s*\{\s*id:\s*nameAsker\b/, "Process id nameAsker exists");

// Exactly one yielding: binding in the whole file, inside the KeyboardPanel block.
const yieldingLines = panel.split("\n").filter((l) => l.includes("yielding:"));
assert.equal(yieldingLines.length, 1, "exactly one 'yielding:' line: " + yieldingLines.join(" | "));
const yieldingIdx = panel.indexOf(yieldingLines[0]);
assert.ok(yieldingIdx > panelStart, "the yielding: binding is inside the KeyboardPanel block");
assert.match(yieldingLines[0], /folderBrowser\.running/);
assert.match(yieldingLines[0], /nameAsker\.running/);
console.log("panel-yielding ok");
