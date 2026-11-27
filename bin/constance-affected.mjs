// Auto-landing helper: given a repo and the files a change touched, work out
// which bin/*.test.mjs files the change can affect, so only those need to run.
//
//   affectedTests(repoDir, changedFiles) -> { all, tests, why }
//
// A test is affected when:
//   - the test file itself changed,
//   - it imports a changed file, directly or transitively (static `import`/
//     `export ... from`, side-effect `import "..."`, dynamic `import("...")`
//     and `require("...")`, relative specifiers resolving to repo files), or
//   - its source mentions a changed file's base name (tests that readFileSync
//     a QML/JSON/JS file by name), or
//   - a .qml file changed and the test mentions "Panel.qml" or ".qml".
//
// A changed package.json, agent-rules file (CLAUDE.md / AGENTS.md / rules.md)
// or bin/constance-sandbox.mjs affects every test: { all: true, tests: all }.
//
// `tests` are repo-relative posix paths ("bin/foo.test.mjs"), sorted.
// `why` maps each affected test to a short reason string. Unreadable files
// are skipped, never fatal. The import graph is built once per call.
import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", ".constance", "dist", "build", ".cache"]);
const RESOLVE_EXTS = ["", ".mjs", ".js", ".json"];
const ALL_TESTS = /(^|\/)(package\.json|CLAUDE\.md|AGENTS\.md|rules\.md)$|(^|\/)bin\/constance-sandbox\.mjs$/;
const IMPORT_RE = /(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

const read = (file) => {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
};

// Every .mjs/.js file under repoDir -> text. node_modules, .git, hidden dirs
// and a few build dirs are skipped. Unreadable files are dropped.
function scanRepo(repoDir) {
  const files = new Map();
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(abs);
      } else if (/\.(mjs|js)$/.test(e.name)) {
        const text = read(abs);
        if (text !== null) files.set(abs, text);
      }
    }
  };
  walk(repoDir);
  return files;
}

// Relative specifier -> absolute path inside the repo, or null. Tries the
// specifier as written, then with .mjs/.js/.json and /index.* appended.
function resolveImport(fromFile, spec, known) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base];
  for (const ext of RESOLVE_EXTS.slice(1)) {
    cands.push(base + ext, path.join(base, "index" + ext));
  }
  for (const c of cands) {
    if (known.has(c) || (fs.existsSync(c) && fs.statSync(c).isFile())) return c;
  }
  return null;
}

// abs path -> Set of abs paths it imports (repo files only).
function buildGraph(files) {
  const graph = new Map();
  for (const [abs, text] of files) {
    const deps = new Set();
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m.slice(1).find(Boolean);
      if (!spec) continue;
      const target = resolveImport(abs, spec, files);
      if (target && target !== abs) deps.add(target);
    }
    graph.set(abs, deps);
  }
  return graph;
}

// All files reachable from `start` through the import graph, including start.
function reachable(graph, start) {
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    for (const dep of graph.get(stack.pop()) || []) {
      if (!seen.has(dep)) { seen.add(dep); stack.push(dep); }
    }
  }
  return seen;
}

const relPosix = (repoDir, abs) => path.relative(repoDir, abs).split(path.sep).join("/");

// Normalize a changedFiles entry to a repo-relative posix path. Absolute paths
// outside the repo are dropped; missing files are kept (a deleted file still
// counts as changed).
function normalizeChanged(repoDir, file) {
  const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(repoDir, file);
  const rel = path.relative(repoDir, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

const hasExt = (name) => /\.[a-z0-9]+$/i.test(name);

export function affectedTests(repoDirArg, changedFiles = []) {
  const repoDir = path.resolve(repoDirArg);
  const changed = [...new Set((changedFiles || []).map((f) => normalizeChanged(repoDir, f)).filter(Boolean))].sort();
  const files = scanRepo(repoDir);
  const all = [...files.keys()]
    .filter((abs) => /\.test\.mjs$/.test(path.basename(abs)))
    .map((abs) => relPosix(repoDir, abs))
    .sort();
  if (!changed.length) return { all: false, tests: [], why: {} };

  // Global triggers: a change here can break any test.
  const globalHit = changed.find((rel) => ALL_TESTS.test(rel));
  if (globalHit) {
    const why = {};
    for (const t of all) why[t] = `all tests: ${globalHit} changed`;
    return { all: true, tests: all, why };
  }

  const changedAbs = new Set(changed.map((rel) => path.join(repoDir, rel)));
  const changedBase = changed.map((rel) => path.basename(rel)).filter(hasExt);
  const qmlHit = changed.find((rel) => rel.endsWith(".qml"));
  const graph = buildGraph(files);

  const tests = [];
  const why = {};
  for (const testRel of all) {
    const testAbs = path.join(repoDir, testRel);
    const text = files.get(testAbs);
    let reason = null;
    if (changedAbs.has(testAbs)) reason = "test file changed";
    if (!reason && text !== undefined) {
      if (qmlHit && (text.includes("Panel.qml") || text.includes(".qml"))) {
        reason = `${qmlHit} is a QML file`;
      } else {
        const hit = [...reachable(graph, testAbs)].find((d) => changedAbs.has(d));
        if (hit) reason = `imports ${relPosix(repoDir, hit)}`;
        else {
          const base = changedBase.find((b) => text.includes(b));
          if (base) reason = `mentions ${base}`;
        }
      }
    }
    if (reason) { tests.push(testRel); why[testRel] = reason; }
  }
  tests.sort();
  return { all: false, tests, why };
}
