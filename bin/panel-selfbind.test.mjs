// `name: name` on a child object names the child's own property, not the outer object, unless
// `name` is an id in that file. The split panel files hit this: it loads, then buttons do nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const top = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const files = ["", "panel/constance", "panel/widgets"].flatMap((d) =>
  fs.readdirSync(path.join(top, d)).filter((f) => f.endsWith(".qml")).map((f) => path.join(d, f)));
const selfBound = (src) => {
  const code = src.replace(/"(?:\\.|[^"\\\n])*"/g, '""').replace(/\/\/[^\n]*/g, "");
  const ids = new Set([...code.matchAll(/\bid:\s*(\w+)/g)].map((m) => m[1]));
  return code.split("\n").flatMap((line, i) =>
    [...line.matchAll(/(?:^|[{;])\s*(\w+):\s*\1\s*(?=$|[;}])/g)].filter((m) => !ids.has(m[1])).map((m) => `${i + 1} ${m[1]}`));
};
assert.deepEqual(selfBound("Item { Chip { root: root; on: true } }"), ["1 root"]);
assert.deepEqual(selfBound("Item { id: root\n Chip { root: root } }"), []);
assert.deepEqual(files.flatMap((f) => selfBound(fs.readFileSync(path.join(top, f), "utf8")).map((h) => `${f}:${h}`)), []);
console.log("panel-selfbind: ok");
