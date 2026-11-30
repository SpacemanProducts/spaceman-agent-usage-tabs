// Constance's post-run guard must not blame a copy's worktree for the test
// suite's own leftover scratch: fake homes (".tmp-home", "constance-hodrive-
// XXXXXX") and mktemp-style temp dirs the tests create and leave behind. A NEW
// untracked temp-named directory holding no tracked files is reported as a
// notice ("scratch left in the worktree: ..."), never as a badPath or a
// violation. Everything else is unchanged: edits to tracked files outside the
// list, new files elsewhere, deletions and renames are still violations, and a
// scratch-named dir that existed before the run or that holds a tracked file is
// NOT excused.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { snapshot, checkRun, scratchDirs } from "./constance-guard.mjs";

// One isolated world per scenario: a fake HOME with a Projects folder holding a
// git repo "app", mirroring how delegate() sets a job up (including the
// .constance/ info/exclude).
function setup({ exclude = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-guard-scratch-"));
  const home = path.join(root, "home"), projects = path.join(home, "Projects"), repo = path.join(projects, "app");
  fs.mkdirSync(repo, { recursive: true });
  const env = { HOME: home, SQUAD_PROJECTS: projects };
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  if (exclude) fs.writeFileSync(path.join(repo, ".git/info/exclude"), ".constance/\n");
  const write = (p, t = "x\n") => { const f = path.join(repo, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  write("readme.md", "r\n");
  git("add", "-A"); git("commit", "-qm", "init");
  return { root, home, projects, repo, env, git, write, before: () => snapshot(env, repo), done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// ---- a leftover ".tmp-home" fake home (the suite's own) is a notice, not a
// violation: ok stays true and badPaths is empty.
{
  const s = setup();
  const b = s.before();
  s.write(".tmp-home/.cache/constance-walls-ygi7pp/limits.json", "{}\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, true, "scratch is not a violation: " + JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, [], "scratch paths are never badPaths");
  assert.ok(res.notices.some((n) => n.includes("scratch left in the worktree") && n.includes(".tmp-home")),
    "the scratch dir is noticed: " + JSON.stringify(res.notices));
  s.done();
}

// ---- a mktemp-style copy dir ("constance-hodrive-1KHr9i") is a notice too.
{
  const s = setup();
  const b = s.before();
  s.write("constance-hodrive-1KHr9i/state.json", "{}\n");
  s.write("constance-hodrive-1KHr9i/deep/nested.txt", "n\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, true, JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, []);
  assert.ok(res.notices.some((n) => n.includes("constance-hodrive-1KHr9i")), JSON.stringify(res.notices));
  s.done();
}

// ---- the fixed temp names ".tmp", "tmp" and a dot-mktemp ".AbC123xyz" are all
// excused when they are new untracked dirs with no tracked files.
{
  const s = setup();
  const b = s.before();
  s.write(".tmp/whatever.txt", "x\n");
  s.write("tmp/whatever.txt", "x\n");
  s.write(".AbC123xyz/whatever.txt", "x\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, true, JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, []);
  const noticed = res.notices.join(" | ");
  for (const name of [".tmp", "tmp", ".AbC123xyz"]) assert.ok(noticed.includes(name), `noticed ${name}: ${noticed}`);
  s.done();
}

// ---- several scratch dirs at once are all excused; a real stray elsewhere is
// still a violation, and the two are reported separately.
{
  const s = setup();
  const b = s.before();
  s.write(".tmp-home/a.txt", "x\n");
  s.write("constance-hodrive-AbCdEf/b.txt", "x\n");
  s.write("stray.txt", "real stray\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, false, "the real stray is still a violation");
  assert.deepEqual(res.badPaths, ["stray.txt"], "only the real stray is a badPath: " + JSON.stringify(res.badPaths));
  assert.ok(res.notices.some((n) => n.includes("scratch left in the worktree") && n.includes(".tmp-home")),
    "scratch noticed alongside the violation: " + JSON.stringify(res.notices));
  assert.ok(res.violations.some((v) => v.includes("stray.txt")), "the stray is still reported: " + JSON.stringify(res.violations));
  s.done();
}

// ---- a scratch-named dir that holds a TRACKED file is NOT excused: the run
// committed a file under "tmp/", so it is a real change outside the list.
{
  const s = setup();
  const b = s.before();
  s.write("tmp/keep.txt", "k\n");
  s.git("add", "-A"); s.git("commit", "-qm", "commit under tmp");
  const c = s.git("rev-parse", "HEAD").trim();
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: c, before: b, env: s.env });
  assert.equal(res.ok, false, "a tracked file under a scratch name is a violation: " + JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, ["tmp/keep.txt"], "not excused: " + JSON.stringify(res.badPaths));
  assert.ok(!res.notices.some((n) => n.includes("scratch left in the worktree")), "no scratch notice: " + JSON.stringify(res.notices));
  s.done();
}

// ---- a scratch-named dir that existed BEFORE the run (its files were already
// dirty) is NOT excused: only NEW scratch dirs are the suite's fresh mess.
{
  const s = setup();
  s.write(".tmp-home/old.txt", "old\n");
  const b = s.before();
  assert.ok(b.dirty.some((p) => p.startsWith(".tmp-home/")), "pre-run scratch recorded dirty");
  s.write(".tmp-home/new.txt", "new\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, false, "a pre-existing scratch dir is not excused: " + JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, [".tmp-home/new.txt"], "the new file under old scratch is a violation: " + JSON.stringify(res.badPaths));
  s.done();
}

// ---- a scratch-named top-level that is a FILE, not a directory, is NOT
// excused: the spec requires a directory.
{
  const s = setup();
  const b = s.before();
  s.write("tmp", "i am a file\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, false, "a file named tmp is not a scratch dir: " + JSON.stringify(res.violations));
  assert.deepEqual(res.badPaths, ["tmp"], JSON.stringify(res.badPaths));
  s.done();
}

// ---- ordinary violations are unchanged: a new file elsewhere, an edit to a
// tracked file outside the list, a deletion and a rename are all still flagged.
{
  const s = setup();
  s.write("keep.txt", "k\n"); s.git("add", "-A"); s.git("commit", "-qm", "track keep");
  const b = s.before();
  s.write("keep.txt", "edited\n"); // tracked edit outside the list
  s.write("brand-new.txt", "n\n"); // new file elsewhere
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, false);
  assert.deepEqual([...res.badPaths].sort(), ["brand-new.txt", "keep.txt"], JSON.stringify(res.badPaths));
  s.done();
}
{
  const s = setup();
  s.write("gone.txt", "g\n"); s.git("add", "-A"); s.git("commit", "-qm", "track gone");
  const b = s.before();
  s.git("rm", "gone.txt"); s.git("commit", "-qm", "delete gone");
  const c = s.git("rev-parse", "HEAD").trim();
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: c, before: b, env: s.env });
  assert.equal(res.ok, false, "a deletion outside the list is a violation");
  assert.deepEqual(res.badPaths, ["gone.txt"], JSON.stringify(res.badPaths));
  s.done();
}
{
  const s = setup();
  s.write("orig.txt", "o\n"); s.git("add", "-A"); s.git("commit", "-qm", "track orig");
  const b = s.before();
  s.git("mv", "orig.txt", "renamed.txt");
  s.git("commit", "-qm", "rename out");
  const c = s.git("rev-parse", "HEAD").trim();
  const res = checkRun({ dir: s.repo, files: ["orig.txt"], commit: c, before: b, env: s.env });
  assert.equal(res.ok, false, "a rename out of the list is a violation");
  assert.deepEqual(res.badPaths, ["renamed.txt"], "the destination is checked: " + JSON.stringify(res.badPaths));
  s.done();
}

// ---- scratchDirs is exported and answers directly: a fresh temp dir is
// listed, a tracked one and a pre-existing one are not.
{
  const s = setup();
  const b = s.before();
  s.write(".tmp-home/a.txt", "x\n");
  let dirs = scratchDirs(s.repo, b);
  assert.deepEqual([...dirs], [".tmp-home"], "fresh scratch listed: " + JSON.stringify([...dirs]));
  fs.rmSync(path.join(s.repo, ".tmp-home"), { recursive: true });
  s.write("tmp/keep.txt", "k\n"); s.git("add", "-A"); s.git("commit", "-qm", "track tmp");
  dirs = scratchDirs(s.repo, b);
  assert.deepEqual([...dirs], [], "a tracked scratch-named dir is not listed: " + JSON.stringify([...dirs]));
  s.done();
}

// ---- real dot-dirs are never scratch: ".constance" (Constance's own) and a
// ".claude" config dir are lowercase words, not random mktemp tails, so a new
// file in them is still a violation.
{
  const s = setup({ exclude: false });
  const b = s.before();
  s.write(".constance/done-9.json", "{}\n");
  s.write(".claude/settings.json", "{}\n");
  const res = checkRun({ dir: s.repo, files: ["readme.md"], commit: "", before: b, env: s.env });
  assert.equal(res.ok, false, "real dot-dirs are not scratch: " + JSON.stringify(res.violations));
  assert.deepEqual([...res.badPaths].sort(), [".claude/settings.json", ".constance/done-9.json"], JSON.stringify(res.badPaths));
  assert.ok(!res.notices.some((n) => n.includes("scratch left in the worktree")), "no scratch notice: " + JSON.stringify(res.notices));
  s.done();
}

console.log("constance-guard.scratch: tests passed");