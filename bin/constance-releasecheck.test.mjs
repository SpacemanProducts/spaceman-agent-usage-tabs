// constance-releasecheck.test.mjs — `C release-check` compares the live plugin
// folder with the work checkout's constance-next branch, read-only (job
// 1605). Everything runs on throwaway git repos under a makeScratchDir root
// with a fake HOME; the real HOME and the real plugin folder are never
// touched, and nothing is committed, staged or fetched — the check must leave
// both repos' HEAD and status byte-identical.
//
//   (a) releaseCheck() reports up-to-date, N ahead, live-dirty (blocked),
//       diverged and a missing live folder;
//   (b) the command string is the safe `git pull --ff-only` line and running
//       the check changes nothing in either repo;
//   (c) the real CLI `node bin/constance.mjs release-check [--json]` answers
//       through dispatch with the CONSTANCE_RELEASE_* env overrides.
//
// Run: node bin/constance-releasecheck.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir, insidePluginsDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "constance.mjs");

const scratch = makeScratchDir("constance-releasecheck-");
assert.ok(scratch, "no writable scratch dir");
assert.equal(insidePluginsDir(scratch), false, "scratch root must not look like a plugins dir");

const fakeHome = path.join(scratch, "home");
fs.mkdirSync(fakeHome, { recursive: true });

const { releaseCheck } = await import("./constance-releasecheck.mjs");

const git = (dir, args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
const must = (dir, args) => {
  const r = git(dir, args);
  assert.equal(r.status, 0, `git ${args.join(" ")} in ${dir}: ${r.stderr}`);
  return (r.stdout || "").trim();
};
const commit = (dir, msg) => must(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg]);
const write = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
const manifest = (dir, v) => write(dir, "manifest.json", JSON.stringify({ id: "spaceman.agent-usage-tabs", version: v }));

// A work checkout whose constance-next is `base` + `ahead` commits; returns
// the base sha (what an older install would sit on).
function makeWork(dir, { ahead = 2, baseVersion = "1.65.0", tipVersion = "1.66.0" } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  must(dir, ["init", "-qb", "main"]);
  manifest(dir, baseVersion);
  write(dir, "a.txt", "base\n");
  must(dir, ["add", "-A"]);
  commit(dir, "base");
  const base = must(dir, ["rev-parse", "HEAD"]);
  must(dir, ["checkout", "-qb", "constance-next"]);
  manifest(dir, tipVersion);
  for (let i = 1; i <= ahead; i++) {
    write(dir, `f${i}.txt`, `change ${i}\n`);
    must(dir, ["add", "-A"]);
    commit(dir, `feature ${i}`);
  }
  return base;
}

// A live install cloned from the work checkout, then moved to `sha`
// (detached) — the shape of a folder installed from an older commit.
function makeLive(workDir, liveDir, sha) {
  const r = spawnSync("git", ["clone", "-q", workDir, liveDir], { encoding: "utf8" });
  assert.equal(r.status, 0, `clone: ${r.stderr}`);
  must(liveDir, ["checkout", "-q", "--detach", sha]);
  return liveDir;
}

const snap = (dir, ref) => ({
  head: must(dir, ["rev-parse", ref]),
  status: must(dir, ["status", "--porcelain"]),
});

// ---- shared fixture: work at 1.66.0 (2 ahead of base 1.65.0) ---------------
const work = path.join(scratch, "work");
const base = makeWork(work);

// (a1) N ahead: live sits on the base commit.
{
  const live = makeLive(work, path.join(scratch, "live-ahead"), base);
  const r = releaseCheck({ live, work, branch: "constance-next" });
  assert.equal(r.checked, true);
  assert.equal(r.ahead, 2);
  assert.equal(r.behind, 0);
  assert.equal(r.diverged, false);
  assert.equal(r.blocked, false);
  assert.deepEqual(r.dirty, []);
  assert.equal(r.workVersion, "1.66.0");
  assert.equal(r.liveVersion, "1.65.0");
  assert.equal(r.line, "1.66.0 ready to install (2 commits ahead, live 1.65.0)");
  assert.equal(r.command, `git -C ${live} pull --ff-only ${work} constance-next`);
}

// (a2) up to date: live sits on the constance-next tip.
{
  const tip = must(work, ["rev-parse", "constance-next"]);
  const live = path.join(scratch, "live-current");
  const r0 = spawnSync("git", ["clone", "-q", work, live], { encoding: "utf8" });
  assert.equal(r0.status, 0, r0.stderr);
  must(live, ["checkout", "-q", "constance-next"]);
  assert.equal(must(live, ["rev-parse", "HEAD"]), tip);
  const r = releaseCheck({ live, work, branch: "constance-next" });
  assert.equal(r.ahead, 0);
  assert.equal(r.behind, 0);
  assert.equal(r.diverged, false);
  assert.equal(r.line, "Up to date (1.66.0)");
}

// (a3) live dirty: a tracked modification blocks the fast-forward.
{
  const live = makeLive(work, path.join(scratch, "live-dirty"), base);
  write(live, "a.txt", "local edit\n");
  const r = releaseCheck({ live, work, branch: "constance-next" });
  assert.equal(r.blocked, true);
  assert.deepEqual(r.dirty, ["a.txt"]);
  assert.equal(r.line, "1.66.0 waiting: live folder has local changes");
}

// (a4) diverged: live has a commit constance-next lacks, and the branch has
// commits live lacks. The clone holds the branch tip, so the live repo can
// see both heads and count each side.
{
  const live = makeLive(work, path.join(scratch, "live-diverged"), base);
  write(live, "local.txt", "live-only\n");
  must(live, ["add", "-A"]);
  commit(live, "live local commit");
  const r = releaseCheck({ live, work, branch: "constance-next" });
  assert.equal(r.checked, true);
  assert.equal(r.diverged, true);
  assert.equal(r.ahead, 2);
  assert.equal(r.behind, 1);
  assert.match(r.line, /diverged/);
  assert.match(r.line, /1 commit/);
}

// (a5) missing live folder: a calm one-line status, exit-clean report.
{
  const r = releaseCheck({ live: path.join(scratch, "no-such-live"), work, branch: "constance-next" });
  assert.equal(r.checked, false);
  assert.match(r.line, /Live folder not found/);
}

// (a6) missing branch in work: also a calm status.
{
  const live = makeLive(work, path.join(scratch, "live-nobranch"), base);
  const r = releaseCheck({ live, work, branch: "no-such-branch" });
  assert.equal(r.checked, false);
  assert.match(r.line, /no branch no-such-branch/);
}

// (b) read-only: HEADs and statuses are identical before and after, and the
// plain output prints the exact install command.
{
  const live = makeLive(work, path.join(scratch, "live-ro"), base);
  const before = { live: snap(live, "HEAD"), work: snap(work, "constance-next") };
  const r = releaseCheck({ live, work, branch: "constance-next" });
  assert.deepEqual(snap(live, "HEAD"), before.live, "live HEAD/status changed");
  assert.deepEqual(snap(work, "constance-next"), before.work, "work HEAD/status changed");
  assert.ok(r.command.startsWith(`git -C ${live} pull --ff-only ${work} constance-next`));

  const env = { ...process.env, HOME: fakeHome, CONSTANCE_RELEASE_LIVE: live, CONSTANCE_RELEASE_WORK: work, CONSTANCE_RELEASE_BRANCH: "constance-next" };
  const p = spawnSync(process.execPath, [CLI, "release-check"], { env, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /ready to install \(2 commits ahead/);
  assert.ok(p.stdout.includes(r.command), "plain output must print the install command");
  assert.deepEqual(snap(live, "HEAD"), before.live, "CLI run changed live");
  assert.deepEqual(snap(work, "constance-next"), before.work, "CLI run changed work");
}

// (c) the real CLI with --json through dispatch and the env overrides.
{
  const live = makeLive(work, path.join(scratch, "live-json"), base);
  const env = { ...process.env, HOME: fakeHome, CONSTANCE_RELEASE_LIVE: live, CONSTANCE_RELEASE_WORK: work, CONSTANCE_RELEASE_BRANCH: "constance-next" };
  const p = spawnSync(process.execPath, [CLI, "release-check", "--json"], { env, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  const r = JSON.parse(p.stdout);
  for (const k of ["ahead", "behind", "workVersion", "liveVersion", "dirty", "blocked", "diverged", "command", "line"]) {
    assert.ok(k in r, `--json report is missing ${k}`);
  }
  assert.equal(r.ahead, 2);
  assert.equal(r.workVersion, "1.66.0");
  assert.equal(r.liveVersion, "1.65.0");
  assert.equal(r.diverged, false);
  assert.equal(r.command, `git -C ${live} pull --ff-only ${work} constance-next`);
}

// Missing live folder through the CLI is still a calm exit 0.
{
  const env = { ...process.env, HOME: fakeHome, CONSTANCE_RELEASE_LIVE: path.join(scratch, "gone"), CONSTANCE_RELEASE_WORK: work };
  const p = spawnSync(process.execPath, [CLI, "release-check", "--json"], { env, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  assert.match(JSON.parse(p.stdout).line, /Live folder not found/);
}

fs.rmSync(scratch, { recursive: true, force: true });
console.log("constance-releasecheck.test.mjs: ok");
