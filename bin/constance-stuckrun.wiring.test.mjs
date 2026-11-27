// constance.mjs wiring check for constance-stuckrun.mjs: constance.mjs must
// import checkStuck/takeOver/takeoverCmd/bindStuckRunDeps from the module,
// call bindStuckRunDeps, and not define those functions itself. Reads the
// source text only; needs no HOME or temp dirs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "constance.mjs"), "utf8");

assert.match(
  src,
  /import\s*\{[^}]*checkStuck[^}]*takeOver[^}]*takeoverCmd[^}]*bindStuckRunDeps[^}]*\}\s*from\s*"\.\/constance-stuckrun\.mjs"/,
  "constance.mjs must import checkStuck/takeOver/takeoverCmd/bindStuckRunDeps from ./constance-stuckrun.mjs",
);

assert.match(
  src,
  /bindStuckRunDeps\s*\(/,
  "constance.mjs must call bindStuckRunDeps",
);

for (const name of ["checkStuck", "takeOver", "takeoverCmd"]) {
  assert.doesNotMatch(
    src,
    new RegExp(`(?:function|const|let|var)\\s+${name}\\s*[=(]`),
    `constance.mjs must not define ${name} itself`,
  );
}

const lines = src.split("\n").length;
assert.ok(lines < 2000, `constance.mjs must stay under 2000 lines, got ${lines}`);

console.log("ok - constance.mjs wired to constance-stuckrun.mjs");
