// Clean uninstall / reset (bin/constance-uninstall.mjs): the plan only ever
// names paths under the fake home or the given worktree root; run() deletes
// for real only with dryRun === false, refuses live jobs without --force,
// refuses escaping paths/symlinks, and removes git worktrees only through
// `git worktree remove --force` — never rm.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plan, run, main } from "./constance-uninstall.mjs";

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "constance-uninstall-test-"));
const home = path.join(root, "home");
// The worktree root is always this test's own folder — never the default
// /var/tmp/constance-worktrees.
const wtRoot = path.join(root, "worktrees");
const stateDir = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
const cdir = path.join(stateDir, "constance");
const cdirB = path.join(stateDir, "constance-b");
const backups = path.join(home, ".local", "share", "agent-usage-tabs-backups");
const proj = path.join(home, "proj");
const cproj = path.join(proj, ".constance");
const wt7 = path.join(wtRoot, "job-7");
const wt8 = path.join(wtRoot, "job-8");
const repoDir = path.join(home, "repo");

const w = (p, s = "x\n") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const d = (p) => fs.mkdirSync(p, { recursive: true });

// --- fixture ---------------------------------------------------------------
d(cdir); d(cdirB); d(backups); d(path.join(home, ".claude")); d(path.join(home, ".codex")); d(cproj); d(wt7); d(wt8); d(repoDir);
w(path.join(stateDir, "settings.json"), "{}\n");
w(path.join(stateDir, "data.json"), "{}\n");
w(path.join(cdir, "jobs.json"), JSON.stringify({ jobs: [
  { id: 7, status: "done", worktree: wt7 },
  { id: 8, status: "done", worktree: wt8, repo: repoDir },
] }));
w(path.join(cdir, "log.jsonl"), "");
w(path.join(cdir, "lessons.json"), "[]\n");
w(path.join(cdir, "scorecard.json"), "{}\n");
w(path.join(cdirB, "queue.json"), "[]\n");
w(path.join(backups, "x.tgz"), "tar");
w(path.join(cproj, "handoff.md"), "handoff\n");
w(path.join(cproj, "done-3.json"), "{}\n");
w(path.join(cproj, "rules.md"), "rules\n");
w(path.join(cproj, "backlog.md"), "backlog\n");
w(path.join(cproj, "goal-spec.md"), "goal\n");
// job-7 is a plain leftover folder (no .git); job-8 is a real git worktree
// (a .git pointer file), recorded in jobs.json with its repo.
w(path.join(wt8, ".git"), "gitdir: /somewhere\n");

// A symlink inside the state dir that points outside every allowed root.
const outside = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "constance-uninstall-outside-"));
w(path.join(outside, "keep.txt"), "outside\n");
fs.symlinkSync(outside, path.join(stateDir, "evil-link"), "dir");
// A file completely outside home and the worktree root, for the refused plan.
const outsideFile = path.join(outside, "plan-target.txt");
w(outsideFile, "do not remove\n");

const gitCalls = [];
const git = (cwd, args) => {
  gitCalls.push({ cwd, args: [...args] });
  return { status: 0, stdout: "", stderr: "" };
};
const exists = (p) => fs.existsSync(p);
const lines = (ls) => ls.join("\n");

// --- live jobs refuse a real run --------------------------------------------
w(path.join(cdir, "jobs.json"), JSON.stringify({ jobs: [{ id: 1, status: "running" }] }));
{
  const p = plan({ home, projects: [proj], scope: "reset", worktrees: wtRoot });
  assert.ok(p.live.length === 1 && p.live[0].status === "running", "plan sees the live job");
  const out = run(p, { dryRun: false, git, home, worktreeRoot: wtRoot });
  assert.ok(lines(out).includes("jobs still live"), "non-dry run is refused: " + lines(out));
  assert.ok(exists(path.join(cdir, "jobs.json")) && exists(path.join(cdir, "log.jsonl")), "nothing removed while refused");
  assert.equal(gitCalls.length, 0, "git is never called on a refused run");
}
w(path.join(cdir, "jobs.json"), JSON.stringify({ jobs: [{ id: 1, status: "held" }] }));
{
  const p = plan({ home, projects: [proj], scope: "reset", worktrees: wtRoot });
  const out = run(p, { dryRun: false, git, home, worktreeRoot: wtRoot });
  assert.ok(lines(out).includes("jobs still live"), "a held job also refuses");
  assert.ok(exists(path.join(cdir, "jobs.json")), "nothing removed while refused");
}
w(path.join(cdir, "jobs.json"), JSON.stringify({ jobs: [
  { id: 7, status: "done", worktree: wt7 },
  { id: 8, status: "done", worktree: wt8, repo: repoDir },
] }));

// --- dry run removes nothing --------------------------------------------------
{
  const p = plan({ home, projects: [proj], scope: "reset", worktrees: wtRoot });
  assert.ok(p.live.length === 0, "no live jobs after the rewrite");
  assert.ok(p.remove.length > 0, "the plan has removals");
  const out = run(p, { git, home, worktreeRoot: wtRoot }); // dryRun defaults to true
  assert.ok(lines(out).includes("dry run: nothing was removed"), "says it is a dry run");
  assert.ok(exists(path.join(cdir, "jobs.json")) && exists(wt7) && exists(path.join(cproj, "handoff.md")),
    "dry run removed nothing");
  assert.equal(gitCalls.length, 0, "dry run never calls git");
}

// --- reset --------------------------------------------------------------------
{
  const p = plan({ home, projects: [proj], scope: "reset", worktrees: wtRoot });
  const out = run(p, { dryRun: false, git, home, worktreeRoot: wtRoot });
  const text = lines(out);
  // job state files are gone
  for (const gone of [
    path.join(cdir, "jobs.json"), path.join(cdir, "log.jsonl"),
    path.join(cdirB, "queue.json"),
    path.join(cproj, "handoff.md"), path.join(cproj, "done-3.json"),
  ]) assert.ok(!exists(gone), `removed: ${gone}`);
  // job-7 (no .git) is deleted as a plain folder
  assert.ok(!exists(wt7), "job-7 folder removed");
  // job-8 (.git pointer) went through git only — the fake git never deletes,
  // so the folder is still there; the recorded call is the proof.
  const rm8 = gitCalls.filter((c) => c.args.includes("worktree") && c.args.includes("remove") && c.args.includes(wt8));
  assert.equal(rm8.length, 1, "job-8 removed via git worktree remove");
  assert.deepEqual(rm8[0].args, ["worktree", "remove", "--force", wt8]);
  assert.equal(rm8[0].cwd, repoDir, "git runs in the job's recorded repo");
  assert.ok(gitCalls.some((c) => c.args.join(" ") === "worktree prune"), "git worktree prune follows");
  assert.ok(!gitCalls.some((c) => c.args.join(" ").includes("job-7")), "job-7 never touched by git");
  assert.ok(exists(wt8), "job-8 was not rm'd — only git was asked");
  assert.ok(text.includes(`removed worktree ${wt8}`), "log says worktree removed");
  // everything that must survive a reset is still there
  for (const kept of [
    path.join(cdir, "lessons.json"), path.join(cdir, "scorecard.json"),
    path.join(stateDir, "settings.json"), path.join(stateDir, "data.json"),
    path.join(backups, "x.tgz"),
    path.join(home, ".claude"), path.join(home, ".codex"),
    path.join(cproj, "rules.md"), path.join(cproj, "backlog.md"), path.join(cproj, "goal-spec.md"),
  ]) assert.ok(exists(kept), `kept: ${kept}`);
  assert.ok(exists(cdir) && exists(cdirB), "the constance dirs themselves stay on reset");
}

// --- uninstall (keepSettings) --------------------------------------------------
{
  const p = plan({ home, projects: [proj], scope: "uninstall", keepSettings: true, worktrees: wtRoot });
  const out = run(p, { dryRun: false, git, home, worktreeRoot: wtRoot });
  const text = lines(out);
  for (const gone of [
    cdir, cdirB, path.join(stateDir, "data.json"),
    path.join(cproj, "handoff.md"), // already gone; harmless
  ]) assert.ok(!exists(gone), `uninstall removed: ${gone}`);
  assert.ok(exists(path.join(stateDir, "settings.json")), "keepSettings keeps settings.json");
  assert.ok(exists(path.join(backups, "x.tgz")), "backups survive uninstall");
  assert.ok(exists(path.join(home, ".claude")) && exists(path.join(home, ".codex")), "agent configs survive");
  assert.ok(exists(path.join(cproj, "rules.md")) && exists(path.join(cproj, "backlog.md")) && exists(path.join(cproj, "goal-spec.md")),
    "project content survives");
  // the escaping symlink is refused, not followed
  assert.ok(text.includes("refused") && text.includes("evil-link"), "escaping symlink refused: " + text);
  assert.ok(exists(path.join(stateDir, "evil-link")), "the refused link itself is untouched");
  assert.ok(exists(path.join(outside, "keep.txt")), "the link target outside the roots is untouched");
}

// --- uninstall removes settings.json too ---------------------------------------
{
  const p = plan({ home, projects: [proj], scope: "uninstall", worktrees: wtRoot });
  run(p, { dryRun: false, git, home, worktreeRoot: wtRoot });
  assert.ok(!exists(path.join(stateDir, "settings.json")), "uninstall without keepSettings removes settings.json");
}

// --- plan/run safety -------------------------------------------------------------
{
  // a plan entry outside home and the worktree root is refused
  const fake = { scope: "reset", home, worktreeRoot: wtRoot, live: [], keep: [],
    remove: [{ path: outsideFile, why: "test" }] };
  const out = run(fake, { dryRun: false, git, home, worktreeRoot: wtRoot });
  assert.ok(lines(out).includes("refused"), "outside-root entry refused: " + lines(out));
  assert.ok(exists(outsideFile), "the outside file is untouched");

  assert.throws(() => plan(), /home/, "plan() with no home throws");
  assert.throws(() => plan({ home, scope: "bogus" }), /scope/, "a bad scope throws");

  const io = () => {};
  assert.equal(main(["--help"], io), 0, "--help exits 0");
  assert.equal(main(["--bogus"], io), 2, "an unknown argument exits 2");
}

fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(outside, { recursive: true, force: true });
console.log("constance-uninstall: tests passed");
