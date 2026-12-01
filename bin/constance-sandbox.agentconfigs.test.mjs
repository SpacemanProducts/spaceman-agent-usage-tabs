// Agent project configs stay read-only inside the worker sandbox: existing
// .mcp.json / .claude / etc. are bound --ro-bind on top of the writable project
// bind (after .constance), so a worker can't plant an MCP server or hooks that
// the owner's own CLIs would later trust. Symlinks (a .codex pointing outside
// the project) are skipped rather than followed. Uses a scratch project inside
// /var/tmp (or a checkout that isn't the live plugin folder), removed in finally — never /tmp, never home.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { AGENT_CONFIGS, protectedPaths, protectedBinds } from "./constance-sandbox.mjs";

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// /var/tmp first; the checkout only when it is not the live plugin folder (the
// shell reloads every plugin on each write there, bin/scratch-root.mjs).
const base = makeScratchDir("constance-agcfg-", { bases: ["/var/tmp", { dir: checkout, prefix: ".cthome.agcfg-" }], skipTmp: true, tmpFallback: false });
assert.ok(base, "no scratch folder outside /tmp and the Omarchy plugins folder; make /var/tmp writable");
try {
  const proj = path.join(base, "proj");
  const outside = path.join(base, "outside-codex");
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const gitEnv = { ...process.env, HOME: base, GIT_CONFIG_GLOBAL: path.join(base, "gitconfig-global") };
  execFileSync("git", ["init", "-q"], { cwd: proj, env: gitEnv });

  fs.writeFileSync(path.join(proj, ".mcp.json"), "{}\n");
  fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".claude", "settings.json"), "{}\n");
  // A symlink to a dir outside the project: must NOT be followed into a bind.
  fs.symlinkSync(outside, path.join(proj, ".codex"), "dir");
  // .cursor deliberately absent.

  for (const x of [".mcp.json", ".claude", ".vscode/mcp.json"]) {
    assert.ok(AGENT_CONFIGS.includes(x), `AGENT_CONFIGS lists ${x}`);
  }

  const paths = protectedPaths(proj);
  assert.ok(paths.includes(path.join(proj, ".mcp.json")), ".mcp.json is protected");
  assert.ok(paths.includes(path.join(proj, ".claude")), ".claude is protected");
  assert.ok(!paths.includes(path.join(proj, ".codex")), "symlinked .codex is skipped");
  assert.ok(!paths.includes(path.join(proj, ".cursor")), "absent .cursor is not listed");

  const binds = protectedBinds(proj);
  const dc = path.join(proj, ".constance");
  const dcIdx = binds.findIndex((x, i) => x === "--ro-bind" && binds[i + 1] === dc);
  assert.ok(dcIdx >= 0, ".constance is ro-bound");
  for (const x of [".mcp.json", ".claude"]) {
    const p = path.join(proj, x);
    const i = binds.findIndex((v, k) => v === "--ro-bind" && binds[k + 1] === p && binds[k + 2] === p);
    assert.ok(i > dcIdx, `${x} is ro-bound after .constance: ${binds.join(" ")}`);
  }
  for (const x of [".codex", ".cursor"]) {
    const p = path.join(proj, x);
    assert.ok(!binds.some((v, k) => v === "--ro-bind" && binds[k + 1] === p && binds[k + 2] === p),
      `${x} gets no ro-bind: ${binds.join(" ")}`);
  }

  console.log("constance-sandbox.agentconfigs: ok");
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
