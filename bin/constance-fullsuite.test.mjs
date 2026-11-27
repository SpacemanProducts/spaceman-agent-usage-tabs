// Constance full-suite watchdog: `node bin/constance.mjs fullsuite` claims
// fullsuite.lock, advances fullsuite.json's `at` watermark to the newest
// merged landing, runs the project's suite once due, releases the lock, and
// answers honestly on a second run ("no new landings") or a fresh lock
// ("already running"). State and repos are mkdtemp throwaways under
// /var/tmp — never the real home, never the project folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-fullsuite-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
const stateHome = path.join(root, "xdg-state");
// stateDir() = $XDG_STATE_HOME/omarchy/agent-usage-tabs/constance
const constanceDir = path.join(stateHome, "omarchy", "agent-usage-tabs", "constance");
fs.mkdirSync(constanceDir, { recursive: true });

const binDir = path.dirname(fileURLToPath(import.meta.url));
const SELF = path.join(binDir, "constance.mjs");

// A tiny git repo whose only test is a passing bin/ok.test.mjs: testCommands
// finds it through `git ls-tree HEAD bin/` and the suite sandbox runs it.
const repo = path.join(root, "repo");
fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q", "-b", "main");
git("config", "user.email", "t@t");
git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "bin", "ok.test.mjs"),
  'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\nconsole.log("ok.test.mjs green");\n');
git("add", "bin/ok.test.mjs");
git("commit", "-qm", "init");

// Two merged landings on that repo. landsuite.json holds 8 prior landings so
// 8 + 2 = FULL_SUITE_EVERY: the suite is actually due and runs for real.
const t1 = Date.now() - 120e3, t2 = Date.now() - 60e3;
fs.writeFileSync(path.join(constanceDir, "jobs.json"), `${JSON.stringify({
  goal: null,
  jobs: [
    { id: "job-1", status: "merged", mergedAt: t1, dir: repo, mergeCommit: "sha-1" },
    { id: "job-2", status: "merged", mergedAt: t2, dir: repo, mergeCommit: "sha-2" },
  ],
  next: 3,
  guards: {},
}, null, 2)}\n`);
fs.writeFileSync(path.join(constanceDir, "landsuite.json"), `${JSON.stringify({ sinceLast: 8 })}\n`);

const env = { ...process.env, HOME: home, XDG_STATE_HOME: stateHome };
const run = () => spawnSync(process.execPath, [SELF, "fullsuite"], { env, encoding: "utf8", timeout: 120e3 });
const marker = () => JSON.parse(fs.readFileSync(path.join(constanceDir, "fullsuite.json"), "utf8"));
const lock = path.join(constanceDir, "fullsuite.lock");

// First run: the marker advances to the newest mergedAt, the suite runs
// green, and the lock is released afterwards.
{
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(marker().at, t2, "fullsuite.json 'at' is the newest mergedAt");
  assert.equal(fs.existsSync(lock), false, "fullsuite.lock is gone afterwards");
  assert.equal(JSON.parse(r.stdout).ok, true, `the due suite ran green: ${r.stdout}`);
}

// Second run: the watermark already covers both landings.
{
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("no new landings"), `second run says so: ${r.stdout}`);
}

// A fresh lock means a check is already running; the run refuses to start.
{
  fs.writeFileSync(lock, String(process.pid));
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("already running"), `fresh lock is reported: ${r.stdout}`);
  assert.equal(marker().at, t2, "the refused run leaves the marker alone");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-fullsuite: tests passed");
