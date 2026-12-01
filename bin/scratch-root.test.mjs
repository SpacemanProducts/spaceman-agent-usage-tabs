// scratch-root.mjs: test scratch folders never land inside an Omarchy plugins
// folder (the shell reloads every plugin on any write there).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { insidePluginsDir, makeScratchDir, realish } from "./scratch-root.mjs";

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const made = [];
process.on("exit", () => { for (const d of made) try { fs.rmSync(d, { recursive: true, force: true }); } catch {} });

// The plugins folder itself and anything under it are refused, existing or not.
const plugins = path.join(os.userInfo().homedir, ".config", "omarchy", "plugins");
assert.ok(insidePluginsDir(plugins));
assert.ok(insidePluginsDir(path.join(plugins, "x.y", ".cthome.testkit-abc", "home")));
assert.ok(!insidePluginsDir("/var/tmp"));
assert.ok(!insidePluginsDir(path.join(os.userInfo().homedir, ".cache")));
// Any path that resolves through .config/omarchy/plugins counts, even under a fake home.
assert.ok(insidePluginsDir("/var/tmp/fakehome/.config/omarchy/plugins/p"));

// A symlink from outside into a plugins folder is followed.
const sandbox = makeScratchDir("scratch-root-test-");
assert.ok(sandbox, "a scratch dir is made"); made.push(sandbox);
const fakePlugins = path.join(sandbox, "h", ".config", "omarchy", "plugins", "p");
fs.mkdirSync(fakePlugins, { recursive: true });
const link = path.join(sandbox, "link");
fs.symlinkSync(fakePlugins, link, "dir");
assert.ok(insidePluginsDir(link), "a symlink into a plugins folder is refused");
assert.equal(realish(path.join(link, "not-yet")), path.join(fs.realpathSync(fakePlugins), "not-yet"));

// Bases inside a plugins folder are skipped, the next base is used.
const out = path.join(sandbox, "ok");
const got = makeScratchDir("pick-", { bases: [{ dir: fakePlugins, prefix: ".cthome.x-" }, link, out], tmpFallback: false });
assert.ok(got && path.dirname(got) === out, "skips plugin-folder bases: " + got);
assert.equal(fs.readdirSync(fakePlugins).length, 0, "nothing was created in the plugins folder");

// The live checkout is refused when it sits in a plugins folder.
if (insidePluginsDir(checkout)) {
  const before = fs.readdirSync(checkout).filter((n) => n.startsWith(".cthome."));
  assert.equal(makeScratchDir("x-", { bases: [{ dir: checkout, prefix: ".cthome.x-" }], tmpFallback: false }), "");
  assert.deepEqual(fs.readdirSync(checkout).filter((n) => n.startsWith(".cthome.")), before);
}

// skipTmp refuses /tmp bases; with no other base and no fallback it returns "".
assert.equal(makeScratchDir("t-", { bases: ["/tmp"], skipTmp: true, tmpFallback: false }), "");

console.log("scratch-root: tests passed");
