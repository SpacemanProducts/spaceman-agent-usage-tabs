// Constance auto-land rebase coverage: when the repo's branch moved after a
// copy branched, landCopy's deps.rebase (constance-landing.mjs) rebases the
// copy onto the new tip INSIDE the merge lock, runLanding retests the affected
// .test.mjs files on the rebased tree, and the landing is still one --no-ff
// merge commit whose copy side contains the target's new commit. A move that
// conflicts leaves the job "conflict" with no merge at all.
//
// Two drivers over the same fake-repo shape:
//   - runSelfMerge(id) end to end — the real landCopy wiring and the real
//     sandboxed suite — for the merged and conflict outcomes;
//   - runLanding(job, deps) directly for the retest itself: its runSuite dep
//     is ours, so each call records whether the target's new file was already
//     in the worktree (the sandboxed suite can't report that — its worktree
//     is deleted when the job lands).
//
// Everything lives under one mkdtemp dir (/var/tmp first, /tmp fallback) with
// a fake HOME/XDG_STATE_HOME set before the constance modules are imported;
// the temp dir is removed at the end. No agent is ever launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-landing-rebase-"));
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(fakeHome, { recursive: true });
process.env.HOME = fakeHome;
process.env.XDG_STATE_HOME = state;

const { runSelfMerge } = await import("./constance-landing.mjs");
const { runLanding } = await import("./constance-autolandrun.mjs");
const { selfMergeBranch } = await import("./constance-selfmerge.mjs");
const { safeGit, trackedDirty } = await import("./constance-git.mjs");
const { repoBranch } = await import("./constance-worktree.mjs");

const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
const sh = (dir, ...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
const commitFile = (dir, file, text, msg) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", file); git(dir, "commit", "-qm", msg);
};
// HEAD's parent list; a self-merge is exactly two.
const parents = (repo) => git(repo, "log", "-1", "--format=%P").split(" ").filter(Boolean);
const mergeCount = (repo) => Number(git(repo, "rev-list", "--merges", "--count", "HEAD"));

// jobs.json the way the store reads it (<state>/omarchy/agent-usage-tabs/constance).
const cdir = path.join(state, "omarchy", "agent-usage-tabs", "constance");
const jobsFile = path.join(cdir, "jobs.json");
const writeJobs = (jobs) => {
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(jobsFile, JSON.stringify({ goal: null, jobs, next: 900, guards: {} }));
};
const jobOf = (id) => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.find((j) => j.id === id);

// A finished self-merging copy job as maybeSelfMerge/spawnSelfMerge leave it.
const copyJob = (id, repo, wt, branch, files, extra = {}) => ({
  id, agent: "devin", worker: `devin-${id}`, copy: true, goal: null,
  dir: repo, worktree: wt, branch, files, task: `job ${id}`, status: "finished",
  summary: `job ${id} done`, commit: git(wt, "rev-parse", "HEAD"),
  startedAt: Date.now() - 120e3, finishedAt: Date.now() - 90e3,
  log: path.join(root, `job-${id}.log`), guardChecked: true,
  selfMerging: true, selfMergeAt: Date.now(), ...extra,
});

// A repo on main plus a copy worktree on constance/job-<id> whose fn commits
// the copy's change. Returns { repo, wt, branch, tip }.
function makeCopy(name, id, base, fn) {
  const repo = path.join(root, name, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t"); git(repo, "config", "user.name", "t");
  for (const [file, text] of Object.entries(base)) commitFile(repo, file, text, `base ${file}`);
  const wt = path.join(root, name, `wt-${id}`);
  const branch = `constance/job-${id}`;
  git(repo, "worktree", "add", "-q", "-b", branch, wt, "HEAD");
  fn(wt);
  return { repo, wt, branch, tip: git(wt, "rev-parse", "HEAD") };
}

// The landed merge is one --no-ff commit whose first parent is the target's
// tip and whose copy side sits ON that tip (the rebase happened).
function assertLandedOn(repo, mainTip) {
  assert.equal(parents(repo).length, 2, "exactly one --no-ff merge commit on top");
  assert.equal(git(repo, "rev-parse", "HEAD^1"), mainTip, "first parent is the target's tip");
  const anc = sh(repo, "merge-base", "--is-ancestor", mainTip, "HEAD^2");
  assert.equal(anc.status, 0, "the target's new commit is an ancestor of the copy side (rebased)");
  assert.equal(mergeCount(repo), 1, "one merge commit in the whole history");
}

try {
  // ---- scenario 1: target moved (non-conflicting), real landCopy path ----
  // The copy changes lib/util.mjs; bin/probe.test.mjs imports it, so it is the
  // affected test the sandboxed suite runs. Main then adds main-moved.txt —
  // no conflict — so the copy must rebase onto it before merging.
  {
    const { repo, wt, branch } = makeCopy("moved", 701, {
      "a.txt": "a\n",
      "lib/util.mjs": "export const v = 1;\n",
      "bin/probe.test.mjs": 'import assert from "node:assert/strict";\nimport { v } from "../lib/util.mjs";\nassert.equal(v, 1);\n',
    }, (w) => commitFile(w, "lib/util.mjs", "export const v = 1;\nexport const w = 2;\n", "copy work"));
    commitFile(repo, "main-moved.txt", "main moved\n", "main moves on");
    const mainTip = git(repo, "rev-parse", "HEAD");
    writeJobs([copyJob(701, repo, wt, branch, ["lib/util.mjs"])]);

    await runSelfMerge(701);

    const j = jobOf(701);
    assert.equal(j.status, "merged", `job ended ${j.status}: ${j.mergeError || ""}`);
    assert.equal(j.mergeCommit, git(repo, "rev-parse", "HEAD"), "the recorded merge is HEAD");
    assertLandedOn(repo, mainTip);
    assert.equal(fs.existsSync(path.join(repo, "main-moved.txt")), true, "the target's file is in the merge");
    assert.equal(git(repo, "branch", "--list", branch).trim(), "", "the merged branch was cleaned up");
    fs.rmSync(path.join(root, "moved"), { recursive: true, force: true });
  }

  // ---- scenario 2: target moved into the same lines — conflict, no merge --
  // The copy and main both rewrite a.txt; the rebase can't apply, so the job
  // is "conflict", the repo keeps main's tip and no merge commit appears.
  {
    const { repo, wt, branch } = makeCopy("conflict", 702, {
      "a.txt": "a\n",
      // probe names a.txt so the change counts as affecting it.
      "bin/probe.test.mjs": 'import assert from "node:assert/strict";\nimport fs from "node:fs";\nassert.ok(fs.existsSync("a.txt")); // a.txt\n',
    }, (w) => commitFile(w, "a.txt", "copy\n", "copy a"));
    commitFile(repo, "a.txt", "main\n", "main a");
    const mainTip = git(repo, "rev-parse", "HEAD");
    writeJobs([copyJob(702, repo, wt, branch, ["a.txt"])]);

    await runSelfMerge(702);

    const j = jobOf(702);
    assert.equal(j.status, "conflict", `job ended ${j.status}`);
    assert.equal(git(repo, "rev-parse", "HEAD"), mainTip, "no merge landed");
    assert.equal(mergeCount(repo), 0, "no merge commit");
    assert.equal(sh(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD").status !== 0, true, "no merge in progress");
    assert.equal(fs.existsSync(wt), true, "the worktree is kept for the owner");
    assert.equal(sh(wt, "rev-parse", "-q", "--verify", "REBASE_HEAD").status !== 0, true, "the failed rebase was aborted");
    fs.rmSync(path.join(root, "conflict"), { recursive: true, force: true });
  }

  // ---- scenario 3: runLanding retests on the rebased tree ---------------
  // Same moved-target shape, driven through runLanding with landCopy's dep
  // shapes and a runSuite that really runs `node <test>` in the worktree. The
  // probe appends one JSON line per run recording whether main-moved.txt was
  // visible: the first run (pre-rebase) must not see it, the retest must.
  {
    const probeLog = path.join(root, "probe-c.log");
    const { repo, wt, branch } = makeCopy("retest", 703, {
      "a.txt": "a\n",
      "lib/util.mjs": "export const v = 1;\n",
      "bin/probe.test.mjs": 'import assert from "node:assert/strict";\nimport fs from "node:fs";\nimport { v } from "../lib/util.mjs";\n'
        + `assert.equal(v, 1);\nfs.appendFileSync(${JSON.stringify(probeLog)}, JSON.stringify({ saw: fs.existsSync("main-moved.txt") }) + "\\n");\n`,
    }, (w) => commitFile(w, "lib/util.mjs", "export const v = 1;\nexport const w = 2;\n", "copy work"));
    commitFile(repo, "main-moved.txt", "main moved\n", "main moves on");
    const mainTip = git(repo, "rev-parse", "HEAD");

    const calls = [];
    const deps = {
      settings: {},
      changedPaths: () => ["lib/util.mjs"],
      diffInsideFiles: () => true,
      // landCopy's shape: each affected test runs as `node <path>` in the
      // worktree; here without the sandbox so the probe can reach the log.
      runSuite: async (dir, tests) => {
        const failed = [], output = [];
        for (const t of tests || []) {
          calls.push({ dir, saw: fs.existsSync(path.join(dir, "main-moved.txt")) });
          const r = spawnSync("node", [t], { cwd: dir, encoding: "utf8" });
          output.push(`$ node ${t}\n${r.stdout || ""}${r.stderr || ""}`);
          if (r.status !== 0) failed.push(`node ${t}`);
        }
        return { ok: failed.length === 0, failed, output: output.join("") };
      },
      withMergeLock: (fn) => fn(),
      selfMergeBranch: (rp, br) => selfMergeBranch(rp, br),
      // landCopy's rebase verbatim: onto the repo's current branch, only when
      // the worktree is clean, aborting a started rebase on conflict.
      rebase: ({ worktree, repo: rp }) => {
        const base = repoBranch(rp);
        if (!base) return { ok: true, moved: false };
        const dirty = trackedDirty(worktree);
        if (dirty === null || dirty.length) return { ok: false, reason: "worktree not clean" };
        const head = () => safeGit(worktree, ["rev-parse", "HEAD"]).stdout.trim();
        const before = head();
        const rb = safeGit(worktree, ["rebase", base]);
        if (rb.status !== 0) {
          const gd = safeGit(worktree, ["rev-parse", "--absolute-git-dir"]).stdout.trim();
          if (gd && ["rebase-merge", "rebase-apply"].some((d) => fs.existsSync(path.join(gd, d)))) safeGit(worktree, ["rebase", "--abort"]);
          return { conflict: true, reason: "conflict, rebase failed" };
        }
        return { ok: true, moved: head() !== before };
      },
    };
    const job = { dir: repo, worktree: wt, branch, guardChecked: true, diffInsideFiles: true, changedPaths: ["lib/util.mjs"] };

    const r = await runLanding(job, deps);

    assert.equal(r.landed, true, JSON.stringify(r));
    assert.equal(r.status, "merged");
    assert.equal(r.retried, true, "the moved branch was retested");
    assert.equal(calls.length, 2, "the affected test ran once before and once after the rebase");
    assert.equal(calls[0].saw, false, "the first run saw the pre-rebase tree");
    assert.equal(calls[1].saw, true, "the retest ran on the rebased tree");
    assert.equal(calls[1].dir, wt);
    const saw = fs.readFileSync(probeLog, "utf8").trim().split("\n").map((l) => JSON.parse(l).saw);
    assert.deepEqual(saw, [false, true], "the probe itself recorded both runs");
    assertLandedOn(repo, mainTip);
    fs.rmSync(path.join(root, "retest"), { recursive: true, force: true });
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-landing.rebase: tests passed");
