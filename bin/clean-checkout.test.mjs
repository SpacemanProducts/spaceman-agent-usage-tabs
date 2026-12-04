// Drives bin/clean-checkout.mjs against a tiny scratch git repo (branch
// constance-next) holding one passing and one failing test, and checks the
// reported counts, the failing-test line and the exit code. Also checks both
// scratch folders (clone and fake home) are gone afterwards.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "clean-checkout.mjs");
const tmpdir = "/var/tmp";

const git = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r;
};

const scratchDirs = () => new Set(fs.existsSync(tmpdir) ? fs.readdirSync(tmpdir) : []);
const leftovers = (before) =>
  [...scratchDirs()].filter((n) => /^clean-(checkout|home)-/.test(n) && !before.has(n));

const src = makeScratchDir("clean-src-");
assert.ok(src, "makeScratchDir failed");
const before = scratchDirs();
try {
  git(src, ["init", "-q", "-b", "constance-next"]);
  fs.mkdirSync(path.join(src, "bin"), { recursive: true });
  fs.writeFileSync(path.join(src, "bin", "pass.test.mjs"), 'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\nconsole.log("pass ok");\n');
  fs.writeFileSync(path.join(src, "bin", "fail.test.mjs"), 'import assert from "node:assert/strict";\nassert.equal(1, 2, "boom");\n');
  git(src, ["add", "bin"]);
  git(src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "tests"]);

  const r = spawnSync(process.execPath, [script, src], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.error, undefined, String(r.error));
  assert.notEqual(r.status, 0, "expected non-zero exit on a failing test");
  assert.match(r.stdout, /1 passed, 1 failed/);
  assert.match(r.stdout, /FAIL bin\/fail\.test\.mjs/);
  assert.doesNotMatch(r.stdout, /FAIL bin\/pass\.test\.mjs/);
  assert.deepEqual(leftovers(before), [], "scratch clone/home folders left behind");
  console.log("clean-checkout.test.mjs: ok");
} finally {
  fs.rmSync(src, { recursive: true, force: true });
}
