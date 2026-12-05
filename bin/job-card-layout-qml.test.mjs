// Item 2 (1.67): a job card's refusal line ("refused: rate limited (429) ...")
// drew on top of the card's own text — the long status sat in a pill anchored
// right in an anchored header row. Static checks on PanelConstanceBoard.qml:
//  - the card's height follows its Column (cardCol.implicitHeight), so it grows;
//  - every direct child of that Column is laid out by it: no anchors, x or y;
//  - the header is a Row (not an Item with anchored children);
//  - the pill shows only the short status word, and the reason is its own
//    wrapped line inside the Column;
//  - inside the card, only the click area and the Column itself use anchors
//    (plus the pill's own centred label).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Line comments are dropped first (string-aware), so an apostrophe in one can't open a string.
function stripComments(src) {
  let out = "", q = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { out += c; if (c === "\\") { out += src[++i] ?? ""; } else if (c === q) q = ""; continue; }
    if (c === '"' || c === "'") { q = c; out += c; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; out += "\n"; continue; }
    out += c;
  }
  return out;
}
const qml = stripComments(fs.readFileSync(path.join(root, "PanelConstanceBoard.qml"), "utf8"));

// The body of the `{ ... }` block opening at index `open` (string-aware).
function blockAt(src, open) {
  let depth = 0, q = "";
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = ""; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced block");
}
// The block of the QML object whose body declares `id: <id>`.
function objectWithId(src, id) {
  const at = src.search(new RegExp(`\\bid:\\s*${id}\\b`));
  assert.ok(at > 0, `object ${id} exists`);
  const open = src.lastIndexOf("{", at);
  return blockAt(src, open);
}
// Direct children of a block: [{ type, body }], plus the block's own lines at depth 0.
function children(body) {
  const kids = [], own = [];
  let i = 0;
  const re = /([A-Z][A-Za-z0-9_.]*)\s*\{/g;
  let depth = 0, q = "", lineStart = 0;
  for (; i < body.length; i++) {
    const c = body[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = ""; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === "\n") { if (depth === 0) own.push(body.slice(lineStart, i)); lineStart = i + 1; continue; }
    if (c === "{" && depth === 0) {
      re.lastIndex = lineStart;
      const m = re.exec(body);
      if (m && m.index < i && body.slice(m.index + m[0].length - 1, i + 1).trim() === "{" && /^\s*$/.test(body.slice(lineStart, m.index))) {
        const b = blockAt(body, i);
        kids.push({ type: m[1], body: b });
        i += b.length + 1;
        lineStart = i + 1;
        continue;
      }
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
  }
  return { kids, own };
}
const ownLines = (body) => children(body).own.map((l) => l.trim()).filter(Boolean);
const placed = (body) => ownLines(body).filter((l) => /^(anchors\.|anchors\s*\{|x\s*:|y\s*:)/.test(l));

const card = objectWithId(qml, "jobCard");
const col = objectWithId(card, "cardCol");

// The card grows with its Column.
assert.match(ownLines(card).join("\n"), /height:\s*cardCol\.implicitHeight\b/, "card height follows cardCol");
assert.match(card, /Column\s*\{\s*\n\s*id:\s*cardCol\b/, "cardCol is a Column");

// Every card line is laid out by the Column.
const { kids } = children(col);
assert.ok(kids.length >= 8, `cardCol has its lines (${kids.length})`);
for (const k of kids) assert.deepEqual(placed(k.body), [], `a ${k.type} line in cardCol is placed absolutely`);
assert.ok(!kids.some((k) => k.type === "Item"), "no bare Item rows (their children would need anchors)");

// Header: a Row with the worker and the short-status pill.
const header = kids[0];
assert.equal(header.type, "Row", "the header line is a Row");
assert.match(header.body, /id:\s*cardWho/);
assert.match(header.body, /id:\s*cardPill/);
assert.match(header.body, /text:\s*jobCard\.stuck\s*\?\s*"stuck"\s*:\s*jobCard\.statusWord\b/, "the pill shows the short word only");
assert.doesNotMatch(header.body, /modelData\.status\b/, "the full status (with its reason) is never in the pill");

// The reason is its own wrapped line, right under the header.
const why = kids[1];
assert.equal(why.type, "Text");
assert.match(why.body, /text:\s*jobCard\.statusWhy\b/);
assert.match(why.body, /wrapMode:\s*Text\.WordWrap/);
assert.match(why.body, /visible:\s*jobCard\.statusWhy\s*!==\s*""/);

// Inside the card, anchors only on the click area and the Column (the pill label is one line).
const anchored = card.split("\n").map((l) => l.trim()).filter((l) => /^anchors\./.test(l));
assert.deepEqual(anchored.sort(), ["anchors.fill: parent", "anchors.left: parent.left", "anchors.margins: Style.space(7)", "anchors.right: parent.right", "anchors.top: parent.top"].sort(),
  "no card line is anchored");

// The split the card uses, run on real and ordinary statuses.
const word = card.match(/property string statusWord:\s*(.+)/)[1];
const whyExpr = card.match(/property string statusWhy:\s*(.+)/)[1];
const run = (expr, status) => new Function("modelData", `return (${expr.startsWith("{") ? `(function()${expr})()` : expr})`)({ status });
assert.equal(run(word, "refused: rate limited (429), retry at 12:30"), "refused");
assert.equal(run(whyExpr, "refused: rate limited (429), retry at 12:30"), "rate limited (429), retry at 12:30");
for (const plain of ["running", "in review", "sent back", "merged", "refused", "", undefined]) {
  assert.equal(run(whyExpr, plain), "", `"${plain}" adds no reason line`);
  assert.equal(run(word, plain), String(plain || ""), `"${plain}" keeps its pill word`);
}

console.log("job-card-layout-qml: all ok");
