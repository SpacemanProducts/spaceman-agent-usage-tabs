// The red Host-level banner (PanelHostBanner.qml) must be hosted on the Constance
// screen and fed from the status payload's hostLevels, with hostLevelsError shown
// as one calm line, and statusPayload must keep returning both fields.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const qml = fs.readFileSync(path.join(root, "PanelConstance.qml"), "utf8");
const at = qml.indexOf("PanelHostBanner {");
assert.ok(at > 0, "PanelConstance.qml hosts PanelHostBanner");
const block = qml.slice(at, qml.indexOf("}", at));
assert.match(block, /levels:\s*panelRoot\.constance && Array\.isArray\(panelRoot\.constance\.hostLevels\)/, "fed from status hostLevels");
assert.ok(at < qml.indexOf("PanelLeadChefPicker {"), "banner sits above the Lead Chef picker");
assert.match(qml, /panelRoot\.constance\.hostLevelsError/, "a levels read failure is shown");
const sv = fs.readFileSync(path.join(root, "bin", "constance-statusview.mjs"), "utf8");
assert.match(sv, /hostLevels, hostLevelsError,/, "statusPayload returns hostLevels and hostLevelsError");
console.log("constance-hostbanner-hosted: tests passed");
