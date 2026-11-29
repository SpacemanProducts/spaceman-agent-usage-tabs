// The SCORECARD section on Constance's screen: per-agent reviewed-job stats
// plus the "Use it or lose it" switch (constanceUseItOrLoseIt in settings.json).
// Source-level checks, same style as the other Panel.qml tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySetting, ALLOWED } from "./settings-set.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Panel.qml is being split into component files; read it plus every .qml file
// in the plugin (recursive, sorted by path, skipping .git, node_modules, docs)
// so these source checks keep seeing the whole panel.
const pluginRoot = path.join(here, "..");
const qmlFiles = [];
const collectQml = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "docs") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectQml(full);
    else if (entry.name.endsWith(".qml")) qmlFiles.push(full);
  }
};
collectQml(pluginRoot);
qmlFiles.sort();
const qml = qmlFiles.map((file) => fs.readFileSync(file, "utf8")).join("\n");

assert.ok(qml.includes('text: "SCORECARD"'), "SCORECARD header exists");
assert.match(qml, /readonly property var constanceScorecard: constanceBoard\.scorecard/, "constanceScorecard property exists");
assert.match(qml, /readonly property bool constanceSpareOn: (?:root\.)?userSettings\.constanceUseItOrLoseIt/, "constanceSpareOn property exists");
assert.ok(qml.includes('root.writeSetting(["constanceUseItOrLoseIt", String(!root.constanceSpareOn)])'), "toggle writes constanceUseItOrLoseIt");
assert.ok(qml.includes("No reviewed jobs yet."), "empty-rows line exists");
// Item 14: the toggle lives once, as a chip in the top row of PanelConstance.qml.
const top = fs.readFileSync(path.join(pluginRoot, "PanelConstance.qml"), "utf8");
const board = fs.readFileSync(path.join(pluginRoot, "PanelConstanceBoard.qml"), "utf8");
assert.ok(top.includes('label: "Use it or lose it"'), "toggle chip is in the top row");
assert.equal((qml.match(/"constanceUseItOrLoseIt", String\(!root\.constanceSpareOn\)/g) || []).length, 1, "toggle exists exactly once");
assert.ok(!board.includes("Use it or lose it"), "old scorecard switch removed");

const opens = (qml.match(/\{/g) || []).length;
const closes = (qml.match(/\}/g) || []).length;
assert.equal(opens, closes, "Panel.qml braces are balanced");

// settings-set accepts the new key and round-trips it as a boolean.
assert.ok(ALLOWED.includes("constanceUseItOrLoseIt"), "constanceUseItOrLoseIt is an allowed setting");
assert.deepEqual(JSON.parse(JSON.stringify(applySetting({}, "constanceUseItOrLoseIt", "true"))), { constanceUseItOrLoseIt: true });
assert.deepEqual(JSON.parse(JSON.stringify(applySetting({}, "constanceUseItOrLoseIt", "false"))), { constanceUseItOrLoseIt: false });
assert.throws(() => applySetting({}, "constanceUseItOrLoseIt", "yes"), /true or false/);

console.log("constance-scorecard-panel: all tests passed");
