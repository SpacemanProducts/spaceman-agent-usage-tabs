// Panel.qml hides its card while the zenity folder chooser or name box runs,
// so the chooser's confirm button is never covered, and leaves root.opened alone.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "Panel.qml"), "utf8");
const m = src.match(/KeyboardPanel\s*\{\s*id:\s*panel[\s\S]*?\n\s*open:\s*([^\n]+)/);
assert.ok(m, "KeyboardPanel open binding found");
const open = m[1].replace(/\s+/g, "");
assert.ok(open.startsWith("root.opened&&"), "card follows root.opened: " + open);
assert.ok(/!\(folderBrowser\.running\|\|nameAsker\.running\)/.test(open), "card hidden while a chooser runs: " + open);
assert.ok(!/opened\s*=\s*false[^\n]*(folderBrowser|nameAsker)/.test(src), "choosers never clear root.opened");
console.log("panel-yield: ok");
