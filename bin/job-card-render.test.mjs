// bin/job-card-render.test.mjs — item 5 (1.68): render the real job card and
// prove no card text can overlap now that the card is one Column.
//
// The jobCard delegate is cut verbatim out of PanelConstanceBoard.qml and
// rendered offscreen by qml6 (QT_QPA_PLATFORM=offscreen; a separate process —
// the owner's shell is never touched or restarted) inside a small harness in a
// mktemp dir: stub Style/Color singletons, stub MiniChip/CopyChip, and a stub
// `root` with the few functions the card calls. The card data comes from the
// real cards()/jobStatus() in bin/constance-board.mjs, so the reason line is
// exactly what the panel would get: the longest realistic refusal, clipped to
// jobStatus's 80 characters. Checks, closed (half width) and open (full width):
//  - the card with the reason line is taller than the same card without it,
//    by at least the reason line's own height;
//  - every visible line sits below the one before it (no overlap) and the last
//    one ends inside the card.
// Skips (exit 0 with a note) only when qml6 is not installed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cards } from "./constance-board.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const qmlBin = ["qml6", "qml"].map((b) => spawnSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).stdout.trim()).find(Boolean);
if (!qmlBin) { console.log("job-card-render: skipped (qml6 not installed)"); process.exit(0); }

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "job-card-render-")); break; } catch {}
}
assert.ok(root && path.isAbsolute(root));
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

// ---- the card data, from the real board code
const LONG_REASON = 'out of credits: upgrade your plan to keep going ("You have used all of your monthly free credits. Upgrade to Pro at https://example.invalid/billing to continue using premium models.")';
const base = { agent: "kilo", worker: "Kilo Code 3", goal: null, task: "Fix the guard so a refused job never overlaps the card text in the column layout", files: ["PanelConstanceBoard.qml", "bin/constance-board.mjs"], startedAt: 1, finishedAt: 2 };
const built = cards({ jobs: [
  { ...base, id: 41, status: "refused", refusal: { kind: "quota", reason: LONG_REASON } },
  { ...base, id: 42, status: "stopped" },
] });
const [withWhy, without] = built;
assert.ok(withWhy.status.startsWith("refused: "), withWhy.status);
assert.ok(withWhy.status.length >= 85, `the longest realistic status line (${withWhy.status.length} chars)`);
assert.ok(!without.status.includes(":"));

// ---- the jobCard block, verbatim
const board = fs.readFileSync(path.join(repo, "PanelConstanceBoard.qml"), "utf8");
const start = board.indexOf("Rectangle {", board.search(/Repeater \{\s*model: root\.constanceBoard\.cards/));
assert.ok(start > 0, "jobCard Repeater found");
function blockEnd(src, open) {
  let depth = 0, q = "";
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = ""; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}
const card = board.slice(start, blockEnd(board, board.indexOf("{", start)));
assert.match(card, /id: jobCard/);

// ---- the harness
const mod = path.join(root, "imports", "qs", "Commons");
fs.mkdirSync(mod, { recursive: true });
fs.writeFileSync(path.join(mod, "qmldir"), "module qs.Commons\nsingleton Style 1.0 Style.qml\nsingleton Color 1.0 Color.qml\n");
fs.writeFileSync(path.join(mod, "Style.qml"), "pragma Singleton\nimport QtQuick\nQtObject {\n  function space(n) { return n }\n  readonly property var font: ({ caption: 12, bodySmall: 13 })\n  readonly property real cornerRadius: 6\n}\n");
fs.writeFileSync(path.join(mod, "Color.qml"), "pragma Singleton\nimport QtQuick\nQtObject { readonly property color accent: \"#4ea1ff\" }\n");
const app = path.join(root, "app");
fs.mkdirSync(app);
for (const n of ["MiniChip", "CopyChip"])
  fs.writeFileSync(path.join(app, `${n}.qml`), "import QtQuick\nItem { property var root; property string label; property string tip; property bool strong; property color tint; signal clicked(); signal copy(); width: 120; height: 20 }\n");

const harness = (open) => `import QtQuick
import QtQuick.Controls
import qs.Commons
Item {
  id: harness
  width: 660; height: 2400
  QtObject {
    id: root
    property color foreground: "#eeeeee"
    property color dim: "#999999"
    property color red: "#ff5555"
    property color orange: "#ffaa33"
    property string fontFamily: "sans-serif"
    property var constanceCardOpen: ${open ? withWhy.id : "null"}
    property var constance: ({ practice: false })
    property var constanceJobDetail: null
    property bool constanceTyping: false
    function soft(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }
    function constanceStatusColor(s) { return foreground }
    function constanceCardTime(c) { return "2 min" }
    function constanceJobReport(d) { return "" }
    function openConstanceCard(id) {}
    function constanceTakeOver(id) {}
    function copyText(t) {}
  }
  property var panelRoot: root
  property var keyCatcher: null
  Flow {
    id: cardFlow
    width: 640
    spacing: 6
    readonly property real half: Math.floor((width - spacing) / 2)
    Repeater {
      id: rep
      model: ${JSON.stringify(open ? [withWhy, { ...without, id: withWhy.id }] : [withWhy, without])}
      ${card}
    }
  }
  function measure(i) {
    var c = rep.itemAt(i), col = null
    for (var k = 0; k < c.children.length; k++) if (c.children[k].spacing !== undefined) col = c.children[k]
    var lines = []
    for (var j = 0; j < col.children.length; j++) {
      var ch = col.children[j]
      if (!ch.visible || ch.height <= 0) continue
      lines.push({ y: ch.y, h: ch.height, text: ch.text !== undefined ? String(ch.text) : "" })
    }
    return { height: c.height, width: c.width, colY: col.y, lines: lines }
  }
  Timer {
    interval: 200; running: true
    onTriggered: { console.log("RESULT " + JSON.stringify([measure(0), measure(1)])); Qt.quit() }
  }
}
`;

// The desktop's platform theme plugin is left out: the render needs none.
const noTheme = { ...process.env };
delete noTheme.QT_QPA_PLATFORMTHEME;
function render(open) {
  const f = path.join(app, `harness-${open ? "open" : "closed"}.qml`);
  fs.writeFileSync(f, harness(open));
  const r = spawnSync(qmlBin, ["-I", path.join(root, "imports"), f], {
    encoding: "utf8", timeout: 60000,
    // QT_FORCE_STDERR_LOGGING: without it console.log goes to journald, not stderr.
    env: { ...noTheme, QT_QPA_PLATFORM: "offscreen", QT_FORCE_STDERR_LOGGING: "1", HOME: path.join(root, "home"), XDG_RUNTIME_DIR: root, XDG_CACHE_HOME: path.join(root, "cache") },
  });
  const outText = `${r.stdout}\n${r.stderr}`;
  const m = outText.match(/RESULT (\[.*\])/);
  assert.ok(m, `qml6 gave no result (exit ${r.status}):\n${outText.slice(-2000)}`);
  return JSON.parse(m[1]);
}

for (const open of [false, true]) {
  const [a, b] = render(open);
  if (process.env.SHOW) console.log(JSON.stringify({ open, a: a.height, b: b.height, lines: a.lines.map((l) => [l.y, l.h]) }));
  const label = open ? "open" : "closed";
  const why = a.lines.find((l) => l.text === withWhy.status.slice(withWhy.status.indexOf(":") + 1).trim());
  assert.ok(why, `${label}: the reason line is shown`);
  assert.ok(why.h > 0);
  // Closed cards are half width, so the 80-char reason wraps to 2 lines there.
  if (!open) assert.ok(why.h >= 2 * a.lines[0].h * 0.6, `${label}: the reason wraps (${why.h}px)`);
  assert.ok(a.height >= b.height + why.h, `${label}: the card grows by the reason line (${a.height} vs ${b.height} + ${why.h})`);
  for (const c of [a, b]) {
    for (let i = 1; i < c.lines.length; i++)
      assert.ok(c.lines[i].y >= c.lines[i - 1].y + c.lines[i - 1].h - 0.5, `${label}: line ${i} (${c.lines[i].text.slice(0, 30)}) overlaps the one above`);
    const last = c.lines[c.lines.length - 1];
    assert.ok(c.colY + last.y + last.h <= c.height + 0.5, `${label}: the last line ends inside the card`);
  }
}

console.log("job-card-render: ok");
