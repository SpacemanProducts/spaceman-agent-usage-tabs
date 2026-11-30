// Item 10: Constance's A/B/C instances in the panel QML. The instance switcher and
// the all-instances overview sit above the goal/setup items, constanceInstanceIds
// is ["A", "B", "C"], the env helper sets CONSTANCE_INSTANCE only for B/C, every
// Process whose command runs constance.mjs binds environment: root.constanceInstanceEnv(),
// and no HoverHandler is a direct child of KeyboardPanel (the QML pitfall that
// already broke the plugin once). Pure text checks — no QML runtime, no real home.
//
// Every check reads the combined source of Panel.qml plus every *.qml under the
// plugin folder (recursively, skipping .git, node_modules, .constance and
// .tmp-test), so it holds both while constanceView is still inline in Panel.qml
// and after it moves into PanelConstance.qml/PanelConstanceBoard.qml. Panel.qml
// is concatenated first and the rest sort by path — PanelConstance.qml before
// PanelConstanceBoard.qml — so "comes before" assertions keep their meaning in
// both layouts (see section A).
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
const pluginDir = path.join(here, "..");

// Panel.qml first (the panel root; the ordering checks rely on its content
// preceding the split-out PanelConstance*.qml files), then every other *.qml
// under the plugin folder in sorted path order.
const SKIP_DIRS = new Set([".git", "node_modules", ".constance", ".tmp-test"]);
function collectQml(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) collectQml(p, out);
    } else if (e.isFile() && e.name.endsWith(".qml")) out.push(p);
  }
  return out;
}
const panelQmlPath = path.join(pluginDir, "Panel.qml");
const qmlFiles = [panelQmlPath, ...collectQml(pluginDir).filter((f) => f !== panelQmlPath)];
const panelQml = qmlFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");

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
// `panelQml` is the combined source of Panel.qml plus every other *.qml (see
// collectQml above); indexes span the concatenation in file order.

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
// Panel.qml re-exposes PanelConstanceState's functions as one-line forwarders
// ("{ return constanceState.X(...) }"); skip those and read the real body.
function realFunctionAt(name) {
  const re = new RegExp("function " + name + "\\b", "g");
  for (const m of code.matchAll(re)) {
    const open = code.indexOf("{", m.index);
    if (!/^\{\s*return\s+constance(State|Runners)\./.test(code.slice(open, open + 80))) return m.index;
  }
  return -1;
}
function functionSource(name) {
  const at = realFunctionAt(name);
  assert.ok(at >= 0, "function " + name + " exists");
  const open = code.indexOf("{", at);
  const close = blockEnd(code, open);
  assert.ok(close > open, "function " + name + " has a body");
  return panelQml.slice(at, close + 1);
}

// --- A) The switcher and overview sit above the goal/setup items -----------------
// Indexes span the concatenated source (Panel.qml first, then sorted *.qml). While
// constanceView is inline in Panel.qml all four ids live there and the order holds
// as before. After the move they live in PanelConstance.qml (which sorts before
// PanelConstanceBoard.qml), where switcher < overview < setup < goalBox already
// holds — provided Panel.qml keeps no earlier copy of those ids, which the move
// guarantees since they are part of constanceView.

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
// Read the real function bodies out of the combined QML source and run them, so a
// refactor that sets the var unconditionally (or for A) fails here.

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
// when its id's `.command =` assignment elsewhere in the combined source does
// (commands set on click). Each must carry `environment: root.constanceInstanceEnv()`
// as a direct property, or instance B/C would silently run as A. One exception is
// forwarded env: ProdReportButton's Process binds `environment: root.instanceEnv`,
// a property its callers set to `root.constanceInstanceEnv()` — accepted below when
// the combined source feeds that property from constanceInstanceEnv().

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
// 9 panel Processes (constanceLastReader, constanceJobReader, constanceGoalsRunner,
// constanceTakeoverRunner, constanceUnreserveRunner, constanceReader, constanceStarter,
// constanceStopper, constanceRecover — they stay in Panel.qml when constanceView moves)
// plus prodReport in panel/constance/ProdReportButton.qml.
assert.equal(processes.length, 10,
  "expected 10 constance.mjs Processes, found: " + processes.map((p) => p.id).join(", "));
for (const p of processes) {
  const direct = [...p.innerText.matchAll(/environment\s*:\s*root\s*\.\s*constanceInstanceEnv\s*\(\s*\)/g)]
    .some((m) => depthAt(p.innerCode, m.index) === 0);
  // Forwarded env: `environment: root.<prop>` is bound when the combined source
  // assigns `<prop>: root.constanceInstanceEnv()` (e.g. ProdReportButton's
  // `instanceEnv`, fed by its Panel.qml/PanelConstanceBoard.qml call sites).
  const forwarded = [...p.innerText.matchAll(/environment\s*:\s*root\s*\.\s*([A-Za-z_$][\w$]*)/g)]
    .some((m) => depthAt(p.innerCode, m.index) === 0
      && new RegExp("\\b" + m[1] + "\\s*:\\s*root\\s*\\.\\s*constanceInstanceEnv\\s*\\(\\s*\\)").test(text));
  assert.ok(direct || forwarded,
    "Process " + p.id + " runs constance.mjs but has no environment: root.constanceInstanceEnv()");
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
