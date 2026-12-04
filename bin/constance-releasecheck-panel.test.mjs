// The release-check line in Constance's panel (job 1606): PanelConstanceState
// runs `node bin/constance.mjs release-check --json` at most once a minute
// (hooked into refreshConstance, so it fires on open and each refresh, never
// on the 3 s status beat), stores the parsed JSON, and PanelConstance.qml
// shows one calm line gated on ahead > 0 with the install command in a
// tooltip. The panel never installs: no install/pull/update command may be
// executed from QML. Source-level checks, same style as the other panel tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-releasecheck-panel-"));
process.env.HOME = home;

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.join(here, "..");
const read = (name) => fs.readFileSync(path.join(pluginRoot, name), "utf8");
const stateQml = read("PanelConstanceState.qml");
const panelQml = read("PanelConstance.qml");
const qml = stateQml + "\n" + panelQml;

// The Process runs release-check --json through the plugin's own constance.mjs.
// Like constanceAdder's add-instance it is instance-free, so the command is set
// dynamically (constance.mjs path in `script`, no CONSTANCE_INSTANCE binding).
assert.match(stateQml, /id:\s*constanceReleaseRunner/, "a Process with id constanceReleaseRunner exists");
assert.match(stateQml, /var script = root\.pluginDir \+ "\/bin\/constance\.mjs"/, "the command uses <pluginDir>/bin/constance.mjs");
assert.match(stateQml, /constanceReleaseRunner\.command = \["node", script, "release-check", "--json"\]/,
  "constanceReleaseRunner runs node <pluginDir>/bin/constance.mjs release-check --json");

// At most once a minute: a timestamp gate plus a not-already-running guard,
// reached from refreshConstance (open and every refresh, not a tight timer).
assert.match(stateQml, /property\s+real\s+constanceReleaseAt:\s*0/, "a last-run timestamp is kept");
assert.match(stateQml, /now\s*-\s*constanceReleaseAt\s*<\s*60000/, "the run is gated to once a minute");
assert.match(stateQml, /constanceReleaseRunner\.running/, "an already-running check is not restarted");
assert.match(stateQml, /function refreshConstance\(\)\s*\{[^}]*maybeConstanceRelease\(\)/,
  "refreshConstance triggers the release check");
assert.ok(!/Timer\s*\{[^}]*constanceReleaseRunner/.test(stateQml), "no dedicated timer drives the check");

// The parsed result is stored in a property (null until a good read) and
// mirrored onto the panel for display.
assert.match(stateQml, /property\s+var\s+constanceRelease:\s*null/, "the parsed result is stored in a property");
assert.match(stateQml, /JSON\.parse\(String\(text \|\| ""\)\)/, "stdout is parsed as JSON");
assert.match(stateQml, /constancePanel\.constanceRelease\s*=/, "the result reaches the panel");
assert.match(panelQml, /property\s+var\s+constanceRelease:\s*null/, "PanelConstance holds the release answer");

// The line is gated on ahead > 0 and hidden on empty/missing line.
assert.match(panelQml, /Number\(r\.ahead\)\s*>\s*0/, "the line requires ahead > 0");
assert.match(panelQml, /constanceReleaseLine[\s\S]*?String\(r\.line\)/, "the line text comes from the payload's line");
assert.match(panelQml, /visible:\s*constancePanel\.constanceReleaseLine\s*!==\s*""/,
  "the line hides when the gated text is empty");
assert.match(panelQml, /text:\s*constancePanel\.constanceReleaseLine/, "the Text shows the gated line");

// The install command is shown only as a tooltip, never executed.
assert.match(panelQml, /constanceReleaseCommand[\s\S]*?String\(r\.command\)/, "the command comes from the payload");
assert.match(panelQml, /PanelToolTip\s*\{[^}]*constanceReleaseCommand/, "the command rides a tooltip");

// No install/pull/update is ever executed from QML: no Process command and no
// execDetached argv may carry those words next to constance.mjs or git.
assert.ok(!/constance\.mjs[^"]*"(install|pull|upgrade|update|self-update)"/.test(qml),
  "no constance.mjs install/pull/update subcommand in QML");
assert.ok(!/\["git"[^\]]*"(pull|fetch|reset|merge)"/.test(qml), "no git pull/fetch/reset from QML");
assert.ok(!/execDetached\([^)]*"(install|pull|upgrade)"/.test(qml), "no install/pull via execDetached");

fs.rmSync(home, { recursive: true, force: true });
console.log("constance-releasecheck-panel: all tests passed");
