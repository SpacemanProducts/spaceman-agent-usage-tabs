// Item 1 of goal 1.58.1: the panel's "+ B"/"+ C" add-instance button. Two halves:
//
//   A) QML text checks over the combined source of Panel.qml plus every *.qml
//      under the plugin folder (same collection as constance-panel-instances):
//      every InstanceSwitcher with id constanceInstanceSwitcher is always
//      visible (no gate on constanceOverviewRows().length), its canAdd /
//      addLabel / onAddClicked are bound to constanceNextAddId /
//      constanceAddInstance, and constanceAddInstance() runs bin/constance.mjs
//      with the "add-instance" argument through the constanceAdder Process.
//
//   B) CLI check with a fake HOME + XDG_STATE_HOME under os.tmpdir() (never the
//      real home): `node bin/constance.mjs add-instance` run twice creates B
//      then C (A's state dir is made on startup), a third run reports
//      {full:true}, and bin/constance-overview.mjs's read() lists A, B and C.
//      The scratch dir is removed at the end.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { read as overviewRead } from "./constance-overview.mjs";
import { stateDir as jobsStateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, "..");
const CLI = path.join(here, "constance.mjs");

// --- QML collection (identical to constance-panel-instances.test.mjs) -----------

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
// length and newlines so indexes still line up with the original.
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

function blockEnd(mask, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < mask.length; i++) {
    if (mask[i] === "{") depth++;
    else if (mask[i] === "}") { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// --- A) The switcher's add button ------------------------------------------------

// Every `InstanceSwitcher { ... }` usage in the combined QML. Panel.qml's inline
// constanceView and the split-out PanelConstance.qml each carry one today; the
// assertions must hold for all of them.
const switchers = [];
for (const m of code.matchAll(/\bInstanceSwitcher\s*\{/g)) {
  const open = m.index + m[0].length - 1;
  const close = blockEnd(code, open);
  assert.ok(close > open, "InstanceSwitcher block at index " + m.index + " is balanced");
  switchers.push({ at: m.index, innerCode: code.slice(open + 1, close), innerText: text.slice(open + 1, close) });
}
assert.ok(switchers.length > 0, "at least one InstanceSwitcher { is used");

for (const [n, sw] of switchers.entries()) {
  const label = "InstanceSwitcher #" + (n + 1) + " (index " + sw.at + ")";

  // No visible gate on the overview row count: the switcher (and its "+" button)
  // must be there even while only instance A exists, i.e. with one row.
  assert.ok(!/constanceOverviewRows\s*\(\s*\)\s*\.\s*length/.test(sw.innerText),
    label + " must not gate on constanceOverviewRows().length");
  assert.ok(!/visible\s*:[^\n]*constanceOverviewRows/.test(sw.innerText),
    label + " must not have a visible: binding that reads constanceOverviewRows");

  // The "+" button appears exactly when the next instance id is known.
  assert.match(sw.innerText, /canAdd\s*:\s*root\s*\.\s*constanceNextAddId\s*\(\s*\)\s*!==\s*""/,
    label + " canAdd is bound to constanceNextAddId()");
  assert.match(sw.innerText, /addLabel\s*:\s*"[^"]*"\s*\+\s*root\s*\.\s*constanceNextAddId\s*\(\s*\)/,
    label + " addLabel is bound to constanceNextAddId()");
  assert.match(sw.innerText, /onAddClicked\s*:\s*root\s*\.\s*constanceAddInstance\s*\(\s*\)/,
    label + " onAddClicked calls constanceAddInstance()");
}
console.log("InstanceSwitcher add-button bindings: " + switchers.length + " switcher(s)");

// constanceAddInstance() must run `node <pluginDir>/bin/constance.mjs
// add-instance` through the constanceAdder Process (no CONSTANCE_INSTANCE — the
// command picks the next missing instance itself).
{
  // Skip Panel.qml's one-line forwarder ("{ return constanceState.constanceAddInstance() }").
  let at = -1;
  for (const m of code.matchAll(/function constanceAddInstance\b/g)) {
    const o = code.indexOf("{", m.index);
    if (!/^\{\s*return\s+constance(State|Runners)\./.test(code.slice(o, o + 80))) { at = m.index; break; }
  }
  assert.ok(at >= 0, "function constanceAddInstance exists");
  const open = code.indexOf("{", at);
  const close = blockEnd(code, open);
  assert.ok(close > open, "function constanceAddInstance has a body");
  const fnText = text.slice(at, close + 1);
  const fnCode = code.slice(at, close + 1);
  assert.match(fnText, /"add-instance"/, "constanceAddInstance passes \"add-instance\"");
  assert.match(fnText, /constance\.mjs/, "constanceAddInstance runs constance.mjs");
  assert.match(fnText, /\/bin\/constance\.mjs|bin\/constance\.mjs/, "constanceAddInstance points at bin/constance.mjs");
  assert.match(fnCode, /constanceAdder\s*\.\s*command\s*=/, "constanceAddInstance sets constanceAdder.command");
  assert.match(fnCode, /constanceAdder\s*\.\s*running\s*=\s*true/, "constanceAddInstance starts constanceAdder");
}
assert.match(text, /\bid\s*:\s*constanceAdder\b/, "a Process with id constanceAdder exists");
console.log("constanceAddInstance -> constance.mjs add-instance: ok");

// --- B) add-instance CLI: A exists, two runs add B then C, third is full ---------

let root = "";
for (const base of [os.tmpdir(), "/var/tmp"]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-panel-addbutton-")); break; } catch {}
}
assert.ok(root, "scratch root");
try {
  const fakeHome = path.join(root, "home");
  const xdgState = path.join(root, "state");
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(xdgState, { recursive: true });
  const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: xdgState };

  const add = () => {
    const r = spawnSync("node", [CLI, "add-instance"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, "add-instance exits 0: " + (r.stderr || r.stdout || ""));
    return JSON.parse(r.stdout.trim().split("\n").pop());
  };

  // constance.mjs creates A's state dir on startup (openStore), so the first
  // add-instance makes B, the second C.
  assert.deepEqual(add(), { id: "B" }, "first add-instance adds B");
  assert.deepEqual(add(), { id: "C" }, "second add-instance adds C");
  assert.deepEqual(add(), { full: true }, "third add-instance reports full");

  // The overview the panel reads (statusview feeds it the existing instance
  // state dirs): A, B and C each get a row.
  const instEnv = { XDG_STATE_HOME: xdgState, HOME: fakeHome };
  const base = jobsStateDir(instEnv);
  const instDirs = INSTANCES.map((id) => ({ id, stateDir: instStateDir(id, base) }))
    .filter((e) => fs.existsSync(e.stateDir));
  assert.deepEqual(instDirs.map((e) => e.id), ["A", "B", "C"], "state dirs A, B, C exist");
  const ov = overviewRead(instDirs);
  assert.deepEqual(ov.rows.map((r) => r.id), ["A", "B", "C"], "overview rows are A, B, C");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-panel-addbutton: all tests passed");
