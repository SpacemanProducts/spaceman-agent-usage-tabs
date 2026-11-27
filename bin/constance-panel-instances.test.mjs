// Item 10: Constance's A/B/C instances in Panel.qml. The instance switcher and
// the all-instances overview sit above the goal/setup items, constanceInstanceIds
// is ["A", "B", "C"], the env helper sets CONSTANCE_INSTANCE only for B/C, every
// Process whose command runs constance.mjs binds environment: root.constanceInstanceEnv(),
// and no HoverHandler is a direct child of KeyboardPanel (the QML pitfall that
// already broke the plugin once). Pure text checks — no QML runtime, no real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let home;
try {
  home = fs.mkdtempSync(path.join("/var/tmp", "constance-panel-instances-"));
} catch {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-panel-instances-"));
}
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");

const here = path.dirname(fileURLToPath(import.meta.url));
const panelQml = fs.readFileSync(path.join(here, "..", "Panel.qml"), "utf8");

// Blank comments (and, unless keepStrings, string literals) to spaces, preserving
// length and newlines so indexes still line up with the original. `code` is for
// structure (braces, keywords); `text` keeps strings so "constance.mjs" inside a
// command array stays visible while comments are gone.
function maskQml(src, keepStrings) {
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
    } else if (!keepStrings && (c === '"' || c === "'")) {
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

const code = maskQml(panelQml, false); // comments + strings blanked
const text = maskQml(panelQml, true);  // comments blanked, strings kept

// Index of the "}" matching the "{" at openIdx, scanning `mask` (strings and
// comments already blanked, so only real braces count).
function blockEnd(mask, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < mask.length; i++) {
    if (mask[i] === "{") depth++;
    else if (mask[i] === "}") { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// Brace depth at position idx inside `inner` (the text between a block's braces):
// 0 = a direct property/child of that block.
function depthAt(inner, idx) {
  let depth = 0;
  for (let i = 0; i < idx; i++) {
    if (inner[i] === "{") depth++;
    else if (inner[i] === "}") depth--;
  }
  return depth;
}

// The source of `function name() { ... }`, sliced from the original file.
function functionSource(name) {
  const at = code.indexOf("function " + name);
  assert.ok(at >= 0, "function " + name + " exists");
  const open = code.indexOf("{", at);
  const close = blockEnd(code, open);
  assert.ok(close > open, "function " + name + " has a body");
  return panelQml.slice(at, close + 1);
}

// --- A) The switcher and overview sit above the goal/setup items -----------------

const iSwitcher = code.search(/\bInstanceSwitcher\s*\{/);
const iOverview = code.search(/\bInstanceOverview\s*\{/);
const iSetup = code.indexOf("id: constanceSetup");
const iGoalBox = code.indexOf("id: constanceGoalBox");
assert.ok(iSwitcher > 0, "InstanceSwitcher { is used");
assert.ok(iOverview > 0, "InstanceOverview { is used");
assert.ok(iSetup > 0, "id: constanceSetup exists");
assert.ok(iGoalBox > 0, "id: constanceGoalBox exists");
assert.ok(iSwitcher < iSetup && iOverview < iSetup,
  "switcher and overview come before constanceSetup (" + iSwitcher + ", " + iOverview + " < " + iSetup + ")");
assert.ok(iSwitcher < iGoalBox && iOverview < iGoalBox,
  "switcher and overview come before constanceGoalBox (" + iSwitcher + ", " + iOverview + " < " + iGoalBox + ")");

// --- B) constanceInstanceIds is exactly ["A", "B", "C"] ---------------------------

assert.match(text, /constanceInstanceIds\s*:\s*\[\s*"A"\s*,\s*"B"\s*,\s*"C"\s*\]/,
  'constanceInstanceIds is ["A", "B", "C"]');

// --- C) The env helper: {} for A (index 0), CONSTANCE_INSTANCE=B/C for 1/2 --------
// Read the real function bodies out of Panel.qml and run them, so a refactor that
// sets the var unconditionally (or for A) fails here.

const idsSrc = functionSource("constanceInstanceId");
const envSrc = functionSource("constanceInstanceEnv");
const makeHelpers = new Function("constanceInstanceIds", "constanceInstance",
  idsSrc + "\n" + envSrc + "\nreturn { id: constanceInstanceId, env: constanceInstanceEnv };");
const instanceIds = ["A", "B", "C"];
for (const [index, want] of [[0, {}], [1, { CONSTANCE_INSTANCE: "B" }], [2, { CONSTANCE_INSTANCE: "C" }]]) {
  const h = makeHelpers(instanceIds, index);
  const env = h.env();
  assert.deepEqual(env, want, "instance " + instanceIds[index] + " (index " + index + ") env");
  assert.equal("CONSTANCE_INSTANCE" in env, index !== 0,
    "CONSTANCE_INSTANCE is set only for non-A instances");
}

// --- D) Every Process that runs constance.mjs binds the env helper -----------------
// A Process runs constance.mjs when its own block mentions it (static command:) or
// when its id's `.command =` assignment elsewhere in the file does (commands set
// on click). Each must carry `environment: root.constanceInstanceEnv()` as a
// direct property, or instance B/C would silently run as A.

const processes = [];
for (const m of code.matchAll(/\bProcess\s*\{/g)) {
  const open = m.index + m[0].length - 1;
  const close = blockEnd(code, open);
  assert.ok(close > open, "Process block at index " + m.index + " is balanced");
  const innerCode = code.slice(open + 1, close);
  const innerText = text.slice(open + 1, close);
  let id = "";
  for (const im of innerText.matchAll(/\bid\s*:\s*([A-Za-z_$][\w$]*)/g)) {
    if (depthAt(innerCode, im.index) === 0) { id = im[1]; break; }
  }
  const runsConstance = innerText.includes("constance.mjs")
    || (id !== "" && new RegExp("\\b" + id + "\\.command\\b[^\\n]*constance\\.mjs").test(text));
  if (runsConstance) processes.push({ id: id || "(anonymous)", innerCode, innerText });
}

assert.ok(processes.length > 0, "found Processes that run constance.mjs");
assert.equal(processes.length, 8,
  "expected 8 constance.mjs Processes, found: " + processes.map((p) => p.id).join(", "));
for (const p of processes) {
  const bound = [...p.innerText.matchAll(/environment\s*:\s*root\s*\.\s*constanceInstanceEnv\s*\(\s*\)/g)]
    .some((m) => depthAt(p.innerCode, m.index) === 0);
  assert.ok(bound, "Process " + p.id + " runs constance.mjs but has no environment: root.constanceInstanceEnv()");
}
console.log("constance.mjs Processes with environment binding: " + processes.length);

// --- E) No HoverHandler is a direct child of KeyboardPanel -------------------------

const kpMatch = /\bKeyboardPanel\s*\{/.exec(code);
assert.ok(kpMatch, "KeyboardPanel { exists");
const kpOpen = kpMatch.index + kpMatch[0].length - 1;
const kpClose = blockEnd(code, kpOpen);
assert.ok(kpClose > kpOpen, "KeyboardPanel block is balanced");
const kpInner = code.slice(kpOpen + 1, kpClose);
const stray = [...kpInner.matchAll(/\bHoverHandler\b/g)]
  .filter((m) => depthAt(kpInner, m.index) === 0);
assert.deepEqual(stray.map((m) => m.index), [],
  "HoverHandler must not be a direct child of KeyboardPanel (nest it, e.g. in PanelKeyCatcher)");

fs.rmSync(home, { recursive: true, force: true });
console.log("constance-panel-instances: all tests passed");
