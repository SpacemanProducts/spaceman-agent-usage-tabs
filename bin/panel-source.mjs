// One readable string with every .qml file's text, Panel.qml first, then the
// rest sorted by relative path. panelFiles() exposes the same order as paths.
// Tests that grep QML across the plugin use this instead of re-walking it.
import fs from "node:fs";
import path from "node:path";

const SKIP = new Set([".git", "node_modules", "docs"]);

export function panelFiles(dir) {
  const root = path.resolve(dir);
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(p);
      } else if (e.name.endsWith(".qml")) {
        files.push(p);
      }
    }
  };
  walk(root);
  const rel = (p) => path.relative(root, p);
  const rest = files.filter((p) => p !== path.join(root, "Panel.qml"));
  rest.sort((a, b) => rel(a).localeCompare(rel(b)));
  const panel = path.join(root, "Panel.qml");
  const ordered = fs.existsSync(panel) ? [panel, ...rest] : rest;
  return ordered;
}

export function panelSource(dir) {
  return panelFiles(dir).map((f) => fs.readFileSync(f, "utf8")).join("\n");
}

import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`${panelFiles(process.argv[2] || ".").length} qml files, ${panelSource(process.argv[2] || ".").length} chars`);
}
