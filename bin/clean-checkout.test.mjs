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
const fallbackDir = path.resolve(here, "..", ".cthome.clean");

const git = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r;
};

const scratchDirs = (dir) => new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const leftovers = (dir, before) =>
  [...scratchDirs(dir)].filter((n) => /^clean-(checkout|home)-/.test(n) && !before.has(n));

const src = makeScratchDir("clean-src-");
assert.ok(src, "makeScratchDir failed");
const beforeTmp = scratchDirs(tmpdir);
const beforeFallback = scratchDirs(fallbackDir);
const report = path.join(src, "scratch-paths.json");
try {
  git(src, ["init", "-q", "-b", "constance-next"]);
  fs.mkdirSync(path.join(src, "bin"), { recursive: true });
  fs.writeFileSync(path.join(src, "bin", "pass.test.mjs"), 'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\nconsole.log("pass ok");\n');
  fs.writeFileSync(path.join(src, "bin", "fail.test.mjs"), 'import assert from "node:assert/strict";\nassert.equal(1, 2, "boom");\n');
  fs.writeFileSync(path.join(src, "bin", "scratch-location.test.mjs"), `
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const dirs = [process.cwd(), process.env.HOME];
for (const dir of dirs) {
  const resolved = path.resolve(dir);
  assert.ok(resolved !== "/tmp" && !resolved.startsWith("/tmp/"), \`scratch dir is under /tmp: \${resolved}\`);
}
fs.writeFileSync(process.env.CLEAN_CHECKOUT_SCRATCH_REPORT, JSON.stringify(dirs));
`);
  git(src, ["add", "bin"]);
  git(src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "tests"]);

  const r = spawnSync(process.execPath, [script, src], {
    encoding: "utf8",
    timeout: 120000,
    env: { ...process.env, CLEAN_CHECKOUT_SCRATCH_REPORT: report },
  });
  assert.equal(r.error, undefined, String(r.error));
  assert.notEqual(r.status, 0, "expected non-zero exit on a failing test");
  assert.match(r.stdout, /2 passed, 1 failed/);
  assert.match(r.stdout, /FAIL bin\/fail\.test\.mjs/);
  assert.match(r.stdout, /\n  \| .*boom/, "the failing test's output tail is printed under its FAIL line");
  assert.doesNotMatch(r.stdout, /  \| .*scratch dir is under/, "passing tests print no output tail");
  assert.doesNotMatch(r.stdout, /FAIL bin\/pass\.test\.mjs/);
  assert.doesNotMatch(r.stdout, /FAIL bin\/scratch-location\.test\.mjs/);
  const dirs = JSON.parse(fs.readFileSync(report, "utf8"));
  assert.equal(dirs.length, 2);
  for (const dir of dirs) {
    assert.ok(dir !== "/tmp" && !dir.startsWith("/tmp/"), `scratch dir is under /tmp: ${dir}`);
    assert.equal(fs.existsSync(dir), false, `scratch dir left behind: ${dir}`);
  }
  assert.deepEqual(leftovers(tmpdir, beforeTmp), [], "scratch folders left under /var/tmp");
  assert.deepEqual(leftovers(fallbackDir, beforeFallback), [], "scratch folders left in .cthome.clean");
  console.log("clean-checkout.test.mjs: ok");
} finally {
  fs.rmSync(src, { recursive: true, force: true });
}
