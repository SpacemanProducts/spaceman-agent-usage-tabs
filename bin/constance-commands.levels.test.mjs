// `constance levels` passes straight through to the sandbox levels CLI, in a
// fake home, and never switches anything on by itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "c-levels-"));
const env = { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), XDG_CONFIG_HOME: path.join(home, "cfg") };
const run = (...a) => spawnSync(process.execPath, [path.join(here, "constance.mjs"), "levels", ...a], { env, encoding: "utf8" });

let r = run("show");
assert.equal(r.status, 0, r.stderr);
assert.match(r.stdout, /strict/i);
r = run("bogus");
assert.equal(r.status, 1);
assert.match(r.stderr, /unknown command/);
assert.match(fs.readFileSync(path.join(here, "constance-commands.mjs"), "utf8"), /\|levels\|/, "levels is in the usage line");
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-commands.levels: ok");
