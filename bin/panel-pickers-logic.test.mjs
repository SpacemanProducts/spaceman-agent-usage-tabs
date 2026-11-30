// PanelPickersLogic.qml: the folder-picker visibility rules, checked by running
// the real JS bodies out of the QML (isConstanceWorktree, folderManualHidden,
// folderDefaultHidden, folderEntryVisible) plus text checks that the picker's
// error surfaces are wired to the panel. No QML runtime, no real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let home;
try {
  home = fs.mkdtempSync(path.join("/var/tmp", "panel-pickers-logic-"));
} catch {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "panel-pickers-logic-"));
}
process.env.HOME = home;

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(pluginDir, rel), "utf8");

const logicSrc = read("PanelPickersLogic.qml");

// Blank comments (and string literals) to spaces, preserving length and
// newlines, so brace matching only sees real code.
function mask(src) {
  const out = src.split("");
  const blank = (i) => { if (out[i] !== "\n") out[i] = " "; };
  let i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < src.length && src[i] !== "\n") { blank(i); i++; }
    } else if (c === "/" && d === "*") {
      blank(i); blank(i + 1); i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { blank(i); i++; }
      if (i < src.length) { blank(i); blank(i + 1); i += 2; }
    } else if (c === '"' || c === "'") {
      const q = c;
      blank(i); i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") { blank(i); if (i + 1 < src.length) blank(i + 1); i += 2; continue; }
        blank(i); i++;
      }
      if (i < src.length) { blank(i); i++; }
    } else i++;
  }
  return out.join("");
}

// The source of `function name(...) { ... }`, sliced from the original file.
function functionSource(masked, src, name) {
  const at = masked.search(new RegExp("function " + name + "\\b"));
  assert.ok(at >= 0, "function " + name + " exists in PanelPickersLogic.qml");
  const open = masked.indexOf("{", at);
  let depth = 0, close = -1;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "{") depth++;
    else if (masked[i] === "}") { depth--; if (depth === 0) { close = i; break; } }
  }
  assert.ok(close > open, "function " + name + " has a body");
  return src.slice(at, close + 1);
}

const masked = mask(logicSrc);
const names = ["isConstanceWorktree", "folderManualHidden", "folderDefaultHidden", "folderEntryVisible"];
const bodies = names.map((n) => functionSource(masked, logicSrc, n)).join("\n");
const helpers = new Function(bodies + "\nreturn { isConstanceWorktree, folderManualHidden, folderDefaultHidden, folderEntryVisible };")();

const { isConstanceWorktree, folderManualHidden, folderDefaultHidden, folderEntryVisible } = helpers;

// Constance worktrees are never shown: the folder itself and anything under it.
for (const folder of ["/var/tmp/constance-worktrees", "/var/tmp/constance-worktrees/job-1", "/var/tmp/constance-worktrees/job-988/sub"]) {
  assert.equal(isConstanceWorktree(folder), true, "isConstanceWorktree(" + folder + ")");
  // Even an entry that would otherwise be visible (pinned + project) stays hidden.
  const entry = { folder: folder, pinned: true, project: true, activity: Date.now() };
  assert.equal(folderEntryVisible(entry), false, "folderEntryVisible hides " + folder);
}
assert.equal(isConstanceWorktree("/var/tmp/constance-worktreesx"), false, "a sibling folder is not a worktree");
assert.equal(isConstanceWorktree("/home/user/constance-work"), false, "the main checkout is not a worktree");

// restored:true makes a default-hidden entry visible again.
const plain = { folder: "/home/user/some-project", activity: 1000 };
assert.equal(folderDefaultHidden(plain), true, "an unmarked folder is default-hidden");
assert.equal(folderEntryVisible(plain), false, "an unmarked folder is not visible");
const restored = { folder: "/home/user/some-project", restored: true, activity: 1000 };
assert.equal(folderDefaultHidden(restored), false, "restored clears the default-hidden rule");
assert.equal(folderEntryVisible(restored), true, "restored:true becomes visible even when default-hidden");
const restoredSystem = { folder: "/var/lib/system-thing", system: true, restored: true, activity: 1000 };
assert.equal(folderEntryVisible(restoredSystem), true, "restored:true also un-hides a system entry");

// hiddenAt null or "" does not count as manually hidden.
for (const hiddenAt of [null, "", "   ", undefined]) {
  const entry = { folder: "/home/user/p", project: true, activity: 500, hiddenAt: hiddenAt };
  assert.equal(folderManualHidden(entry), false, "hiddenAt " + JSON.stringify(hiddenAt) + " is not a hide time");
  assert.equal(folderEntryVisible(entry), true, "entry with hiddenAt " + JSON.stringify(hiddenAt) + " stays visible");
}

// hiddenAt >= activity hides the entry; a newer activity shows it again.
const hidden = { folder: "/home/user/p", project: true, activity: 500, hiddenAt: 500 };
assert.equal(folderManualHidden(hidden), true, "hiddenAt equal to activity hides");
assert.equal(folderEntryVisible(hidden), false, "hiddenAt >= activity hides the entry");
const hiddenOlder = { folder: "/home/user/p", project: true, activity: 400, hiddenAt: 500 };
assert.equal(folderEntryVisible(hiddenOlder), false, "hiddenAt newer than activity hides");
const shownAgain = { folder: "/home/user/p", project: true, activity: 600, hiddenAt: 500 };
assert.equal(folderManualHidden(shownAgain), false, "activity newer than hiddenAt is not hidden");
assert.equal(folderEntryVisible(shownAgain), true, "a newer activity shows the entry again");
// A string hiddenAt still counts (the QML accepts numeric strings).
assert.equal(folderManualHidden({ folder: "/x", project: true, activity: 500, hiddenAt: "500" }), true, "numeric string hiddenAt hides");

// The picker's error string reaches the panel and the widgets.
assert.match(read("Panel.qml"), /property alias folderActionError: pickersLogic\.folderActionError/,
  "Panel.qml aliases folderActionError from pickersLogic");
const folderPicker = read("panel/widgets/FolderPicker.qml");
assert.match(folderPicker, /Text\s*\{[^}]*?text:\s*root\.folderActionError/s,
  "FolderPicker.qml has a Text showing root.folderActionError");
const settings = read("PanelSettings.qml");
assert.match(settings, /root\.settingsWriteError/, "PanelSettings.qml shows root.settingsWriteError");

fs.rmSync(home, { recursive: true, force: true });
console.log("panel-pickers-logic: tests passed");
