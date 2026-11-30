// Guards the "missing root:" bug class: a component whose file declares
// `property var root` (or `required property var root`) and reads root.* needs
// that property at every instantiation (`Name { root: ... }`). Without it the
// bindings see an empty root and fail silently — PanelFirstRunCard's Confirm
// chip once lost its root: binding and saved nothing. For every *.qml file
// that needs root, every `Name {` instantiation in another QML file must carry
// a `root:` binding at the block's own level (a nested child's root: does not
// count). The self-check strips PanelFirstRunCard's MiniChip root: binding in
// memory and proves the checker catches exactly that bug.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { codeOnly } from "./qml-imports.mjs";

const plugin = path.dirname(path.dirname(new URL(import.meta.url).pathname));

// Every *.qml under dir, recursively; .git, node_modules, .constance and
// .tmp-test are skipped (same walk as qml-imports.test.mjs).
const SKIP = new Set([".git", "node_modules", ".constance", ".tmp-test"]);
function* walkQml(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walkQml(p); }
    else if (e.name.endsWith(".qml")) yield p;
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `property var root`, `required property var root`, `readonly property string root` …
// `property alias root:` does not count (an alias named root is not the Panel).
const DECLARES_ROOT = /(?:\b(?:required|readonly)\s+)*property\s+(?!alias\b)[A-Za-z_$][\w$]*(?:\s*<[^>\n]*>)?(?:\[\])?\s+root\b/;
// `root.foo` — also `x.root.foo`, which is still this component's root property.
const USES_ROOT = /(?<![\w$])root\.[A-Za-z_$]/;

function needsRoot(text) {
  const code = codeOnly(text);
  return DECLARES_ROOT.test(code) && USES_ROOT.test(code);
}

// Index of the `}` matching the `{` at openIdx (code has strings/comments blanked).
function matchBrace(code, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

// A `root:` binding at the instantiation block's own level: depth 1 inside the
// braces, so a nested child's `root:` does not satisfy it.
function ownLevelRootSpan(code, openIdx, closeIdx) {
  const bind = /(?<![\w$.])root\s*:/y;
  let depth = 1;
  for (let i = openIdx + 1; i < closeIdx; i++) {
    const c = code[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (depth !== 1) continue;
    bind.lastIndex = i;
    const m = bind.exec(code);
    if (m && m.index < closeIdx) return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

function lineOf(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) if (text[i] === "\n") line++;
  return line;
}

// sources: [{ path, text }] — every QML file. Returns problem strings.
function findMissingRoots(sources) {
  const files = sources.map((s) => {
    const code = codeOnly(s.text);
    return { ...s, code, name: path.basename(s.path, ".qml"), root: needsRoot(s.text) };
  });
  // Component name -> does any file with that name need root.
  const needs = new Map();
  for (const f of files) if (f.root) needs.set(f.name, (needs.get(f.name) || []).concat(f.path));
  const problems = [];
  for (const g of files) {
    for (const [name, owners] of needs) {
      if (owners.includes(g.path)) continue; // a file never instantiates itself
      const re = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*\\{`, "g");
      let m;
      while ((m = re.exec(g.code))) {
        const openIdx = g.code.indexOf("{", m.index);
        const closeIdx = matchBrace(g.code, openIdx);
        if (closeIdx < 0) continue;
        if (!ownLevelRootSpan(g.code, openIdx, closeIdx)) {
          problems.push(`${path.relative(plugin, g.path)}:${lineOf(g.text, m.index)}: ${name} { is instantiated without a root: binding`);
        }
      }
    }
  }
  return problems;
}

const realSources = [...walkQml(plugin)].map((p) => ({ path: p, text: fs.readFileSync(p, "utf8") }));

// Sanity: the needs-root set is what we expect (the Panel pieces and widgets).
const rootNames = [...new Set(realSources.filter((s) => needsRoot(s.text)).map((s) => path.basename(s.path, ".qml")))].sort();
assert.ok(rootNames.includes("MiniChip") && rootNames.includes("PanelFirstRunCard") && rootNames.includes("FolderPicker"),
  "needs-root detection found: " + rootNames.join(", "));
assert.ok(!rootNames.includes("Panel") && !rootNames.includes("UsageChart") && !rootNames.includes("WeeklySummary"),
  "id: root files are not 'needs root': " + rootNames.join(", "));

// Self-check: strip the `root:` binding from PanelFirstRunCard's MiniChip in
// memory; the same checker must report it (the bug that left Confirm saving
// nothing).
function dropFirstRootBinding(text, name) {
  const code = codeOnly(text);
  const re = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*\\{`, "g");
  const m = re.exec(code);
  assert.ok(m, `${name} { not found`);
  const openIdx = code.indexOf("{", m.index);
  const closeIdx = matchBrace(code, openIdx);
  const span = ownLevelRootSpan(code, openIdx, closeIdx);
  assert.ok(span, `${name} { has no root: binding to strip`);
  // The binding runs to the next ';' or newline in the (string-blanked) code.
  let end = span.end;
  while (end < code.length && code[end] !== ";" && code[end] !== "\n") end++;
  return text.slice(0, span.start) + text.slice(end);
}

const firstRunPath = path.join(plugin, "PanelFirstRunCard.qml");
const firstRun = realSources.find((s) => s.path === firstRunPath);
assert.ok(firstRun, "PanelFirstRunCard.qml exists");
const stripped = dropFirstRootBinding(firstRun.text, "MiniChip");
assert.notEqual(stripped, firstRun.text, "the strip actually removed the binding");
const buggySources = realSources.map((s) => (s.path === firstRunPath ? { ...s, text: stripped } : s));
const selfProblems = findMissingRoots(buggySources);
assert.ok(selfProblems.some((p) => p.includes("PanelFirstRunCard.qml") && p.includes("MiniChip")),
  "checker must flag the stripped MiniChip root: binding, got: " + JSON.stringify(selfProblems));

// The real tree: every instantiation of a needs-root component passes root:.
// A genuine miss found here is allow-listed below with a comment naming it —
// fix the QML, don't grow this list.
const ALLOW_LIST = new Set([
  // "PanelFoo.qml:12: Bar { ... }",
]);
const problems = findMissingRoots(realSources).filter((p) => !ALLOW_LIST.has(p));
assert.deepEqual(problems, [], "instantiations of root-requiring components missing root:");

console.log("qml-root-required: tests passed (" + rootNames.length + " root-requiring components)");
