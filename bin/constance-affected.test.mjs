// Tests for bin/constance-affected.mjs: which bin/*.test.mjs files a change
// affects — the test itself, anything it imports directly or transitively,
// tests that mention a changed file's base name, QML rules, and the
// affects-everything triggers (package.json, rules files, constance-sandbox).
// Runs against a tiny fake repo under mktemp; the fake HOME is a guard so
// nothing can ever touch the real one.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { affectedTests } from "./constance-affected.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "constance-affected-"));
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const v of ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
  process.env[v] = path.join(tmp, v.toLowerCase());
  fs.mkdirSync(process.env[v], { recursive: true });
}

// ---------- fake repo ----------
const repo = path.join(tmp, "repo");
const w = (rel, text) => {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};

w("bin/alpha.test.mjs", `import assert from "node:assert";\nimport { a } from "./alpha.mjs";\nassert.ok(a);\n`);
w("bin/alpha.mjs", `import { b } from "./lib/beta.mjs";\nexport const a = b + 1;\n`);
w("bin/lib/beta.mjs", `import { c } from "../shared/gamma.js";\nexport const b = c * 2;\n`);
w("bin/shared/gamma.js", `export const c = 21;\n`);

w("bin/dyn.test.mjs", `const m = await import("./dynmod.mjs");\nconsole.log(m.x);\n`);
w("bin/dynmod.mjs", `export const x = 1;\n`);

w("bin/read.test.mjs", `import fs from "node:fs";\nconst qml = fs.readFileSync("Panel.qml", "utf8");\nconst data = JSON.parse(fs.readFileSync("data.json", "utf8"));\nconsole.log(qml, data);\n`);
w("bin/other.test.mjs", `import assert from "node:assert";\nassert.equal(1, 1);\n`);

w("Panel.qml", `import QtQuick\n`);
w("UsageChart.qml", `import QtQuick\n`);
w("data.json", `{"x":1}\n`);
w("README.md", `# fake repo\n`);
fs.mkdirSync(path.join(repo, "node_modules", "junk"), { recursive: true });
w("node_modules/junk/ignored.mjs", `import "../../bin/alpha.mjs";\n`);

const rel = (r) => affectedTests(repo, r);

// ---------- empty / unrelated ----------
assert.deepEqual(rel([]), { all: false, tests: [], why: {} });
assert.deepEqual(rel(["README.md"]), { all: false, tests: [], why: {} }, "README touches nothing");
assert.deepEqual(rel(["../outside.txt"]), { all: false, tests: [], why: {} }, "outside-repo paths are dropped");
assert.deepEqual(rel([path.join(tmp, "absent.mjs")]), { all: false, tests: [], why: {} }, "absolute outside path dropped");

// ---------- the test file itself ----------
let r = rel(["bin/other.test.mjs"]);
assert.deepEqual(r.tests, ["bin/other.test.mjs"]);
assert.equal(r.why["bin/other.test.mjs"], "test file changed");

// ---------- direct and transitive imports ----------
r = rel(["bin/alpha.mjs"]);
assert.deepEqual(r.tests, ["bin/alpha.test.mjs"]);
assert.equal(r.why["bin/alpha.test.mjs"], "imports bin/alpha.mjs");

r = rel(["bin/lib/beta.mjs"]);
assert.deepEqual(r.tests, ["bin/alpha.test.mjs"], "transitive through alpha.mjs");
assert.equal(r.why["bin/alpha.test.mjs"], "imports bin/lib/beta.mjs");

r = rel(["bin/shared/gamma.js"]);
assert.deepEqual(r.tests, ["bin/alpha.test.mjs"], "transitive through .js two levels deep");
assert.match(r.why["bin/alpha.test.mjs"], /^imports bin\/shared\/gamma\.js$/);

// dynamic import specifier counts
r = rel(["bin/dynmod.mjs"]);
assert.deepEqual(r.tests, ["bin/dyn.test.mjs"]);

// node: specifiers and node_modules never create edges
r = rel(["node_modules/junk/ignored.mjs"]);
assert.deepEqual(r.tests, [], "node_modules is not scanned and its imports don't count");

// ---------- base-name mentions ----------
r = rel(["data.json"]);
assert.deepEqual(r.tests, ["bin/read.test.mjs"]);
assert.equal(r.why["bin/read.test.mjs"], "mentions data.json");

// a changed file nobody imports or mentions affects nothing
w("stray.txt", "hi\n");
r = rel(["stray.txt"]);
assert.deepEqual(r.tests, [], "basename nobody mentions is not an effect");

// ---------- QML ----------
r = rel(["Panel.qml"]);
assert.deepEqual(r.tests, ["bin/read.test.mjs"], "Panel.qml change hits tests mentioning .qml");
assert.equal(r.why["bin/read.test.mjs"], "Panel.qml is a QML file");

r = rel(["UsageChart.qml"]);
assert.deepEqual(r.tests, ["bin/read.test.mjs"], "any .qml change hits .qml-mentioning tests");

// ---------- global triggers ----------
for (const f of ["package.json", "CLAUDE.md", "AGENTS.md", "sub/dir/rules.md", "bin/constance-sandbox.mjs"]) {
  r = rel([f]);
  assert.equal(r.all, true, `${f} affects all`);
  assert.deepEqual(r.tests, ["bin/alpha.test.mjs", "bin/dyn.test.mjs", "bin/other.test.mjs", "bin/read.test.mjs"].sort());
  assert.ok(r.why["bin/alpha.test.mjs"].includes(f), `${f} gives a reason`);
}

// ---------- multiple changes combine; sorted output ----------
r = rel(["bin/dynmod.mjs", "bin/other.test.mjs", "data.json"]);
assert.deepEqual(r.tests, ["bin/dyn.test.mjs", "bin/other.test.mjs", "bin/read.test.mjs"]);
assert.equal(r.why["bin/dyn.test.mjs"], "imports bin/dynmod.mjs");
assert.equal(r.why["bin/other.test.mjs"], "test file changed");
assert.equal(r.why["bin/read.test.mjs"], "mentions data.json");

// ---------- unreadable files are tolerated ----------
const unreadable = path.join(repo, "bin", "broken.mjs");
w("bin/broken.mjs", `import { ghost } from "./nope.mjs";\nexport const z = ghost;\n`);
fs.chmodSync(unreadable, 0o000);
try {
  r = rel(["bin/alpha.mjs"]);
  assert.deepEqual(r.tests, ["bin/alpha.test.mjs"], "unreadable module doesn't crash the scan");
} finally {
  fs.chmodSync(unreadable, 0o644);
}

// a test importing a missing module still works
w("bin/lonely.test.mjs", `import { q } from "./missing.mjs";\nconsole.log(q);\n`);
r = rel(["bin/dynmod.mjs"]);
assert.ok(r.tests.includes("bin/lonely.test.mjs") === false, "missing import resolves to nothing");
r = rel(["bin/alpha.mjs"]);
assert.deepEqual(r.tests, ["bin/alpha.test.mjs"], "graph tolerates dangling specifiers");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("constance-affected: tests passed");
