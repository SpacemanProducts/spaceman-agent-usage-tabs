// Constance auto-land, executed for real: planLanding's steps are run against
// a throwaway git repo in /var/tmp — affected tests outside a fake merge lock,
// rebase + `merge --no-ff` inside it, one retest outside the lock when the
// rebase moved the branch, and landDecision/landingCounter gating the result.
// Nothing touches the real home or the project folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Scratch goes under /var/tmp per the job spec; fall back to the system temp
// dir only where /var/tmp is not writable (e.g. a read-only sandbox mount).
const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-landrun-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;

const { landDecision, planLanding, landingCounter, FULL_SUITE_EVERY } = await import("./constance-autoland.mjs");

const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });

// A repo on main with one commit (a.txt = "a").
function makeRepo(name) {
  const repo = path.join(root, name, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t"); git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt"); git(repo, "commit", "-qm", "init");
  return repo;
}
// A job copy: a worktree on constance/job-<id> at main's tip; fn makes its commits.
function makeCopy(repo, id, fn) {
  const worktree = path.join(root, path.basename(repo), `wt-${id}`);
  const branch = `constance/job-${id}`;
  git(repo, "worktree", "add", "-q", "-b", branch, worktree, "HEAD");
  fn(worktree);
  return { worktree, branch };
}
const commitFile = (dir, file, text, msg) => {
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", file); git(dir, "commit", "-qm", msg);
};

// Executes a planLanding plan for real. `runTest(test, info)` is injected and
// returns { ok, tail }; info = { worktree, locked }. Returns the collected
// per-test results, the event log and whether the merge happened.
function execute(plan, { repo, worktree, branch, runTest }) {
  const events = [];
  let held = false;
  const lock = (fn) => { held = true; try { return fn(); } finally { held = false; } };
  const head = (d) => git(d, "rev-parse", "HEAD").trim();
  const results = [];
  const runTests = (step) => {
    for (const t of step.tests) {
      const r = runTest(t, { worktree, locked: held });
      events.push({ type: "test", test: t, held });
      results.push({ test: t, ok: !!r.ok, tail: r.tail || "" });
    }
  };
  const decide = (rs) => landDecision({
    guardClean: true, diffInsideFiles: true,
    affected: {
      ran: rs.length, passed: rs.filter((r) => r.ok).length,
      failed: rs.filter((r) => !r.ok).map((r) => ({ test: r.test, tail: r.tail })),
    },
  });
  let landed = false, decision = null;
  for (const step of plan) {
    if (step.kind === "test") {
      const before = results.length;
      runTests(step);
      const d = decide(results.slice(before));
      decision = d;
      if (!d.land) return { landed, decision: d, results, events };
      continue;
    }
    if (step.kind !== "landing") continue;
    const moved = lock(() => {
      const was = head(worktree);
      git(worktree, "rebase", "main");
      const m = head(worktree) !== was;
      events.push({ type: "rebase", held: true, moved: m });
      return m;
    });
    if (moved && step.onRebaseMoved) {
      const before = results.length;
      runTests(step.onRebaseMoved);
      const d = decide(results.slice(before));
      decision = d;
      if (!d.land) return { landed, decision: d, results, events };
    }
    lock(() => {
      git(repo, "merge", "--no-ff", "-q", "-m", `land ${branch}`, branch);
      events.push({ type: "merge", held: true });
    });
    landed = true;
  }
  return { landed, decision, results, events };
}

const pass = () => ({ ok: true });

// Main moved on: the rebase moves the branch, the affected tests run once
// before it (old tree) and exactly once after it (new tree), never under the
// lock, and the --no-ff merge lands both sides.
{
  const repo = makeRepo("moved");
  const c = makeCopy(repo, 1, (wt) => commitFile(wt, "b.txt", "b\n", "copy b"));
  commitFile(repo, "m.txt", "m\n", "main moved");
  const calls = [];
  const r = execute(planLanding({ tests: ["node bin/x.test.mjs"], worktree: c.worktree, branch: c.branch }), {
    repo, worktree: c.worktree, branch: c.branch,
    runTest: (t, info) => {
      assert.equal(info.locked, false, "tests never run under the merge lock");
      calls.push({ t, sawMainWork: fs.existsSync(path.join(info.worktree, "m.txt")) });
      return pass();
    },
  });
  assert.equal(r.landed, true, JSON.stringify(r.decision));
  assert.equal(calls.length, 2, "a moved rebase retests exactly once");
  assert.deepEqual(calls.map((c) => c.sawMainWork), [false, true], "retest saw the rebased tree");
  assert.ok(r.events.every((e) => e.type !== "test" || e.held === false), "no test event under the lock");
  assert.ok(r.events.every((e) => e.type === "test" || e.held === true), "rebase and merge ran under the lock");
  assert.equal(r.events.filter((e) => e.type === "rebase")[0].moved, true);
  assert.equal(fs.readFileSync(path.join(repo, "m.txt"), "utf8"), "m\n");
  assert.equal(fs.readFileSync(path.join(repo, "b.txt"), "utf8"), "b\n");
  assert.equal(git(repo, "log", "-1", "--format=%P").trim().split(" ").length, 2, "a real --no-ff merge commit");
}

// Main never moved: the rebase is a no-op, tests run once, still a merge commit.
{
  const repo = makeRepo("still");
  const c = makeCopy(repo, 2, (wt) => commitFile(wt, "b.txt", "b\n", "copy b"));
  let n = 0;
  const r = execute(planLanding({ tests: ["t"], worktree: c.worktree, branch: c.branch }), {
    repo, worktree: c.worktree, branch: c.branch,
    runTest: () => { n++; return pass(); },
  });
  assert.equal(r.landed, true);
  assert.equal(n, 1, "no retest when the rebase did not move the branch");
  assert.equal(r.events.filter((e) => e.type === "rebase")[0].moved, false);
  assert.equal(git(repo, "log", "-1", "--format=%P").trim().split(" ").length, 2, "--no-ff even when a fast-forward was possible");
}

// A failing affected test blocks the landing before any git write, and the
// refusal log names the test plus only the last 20 lines of its output.
{
  const repo = makeRepo("fail");
  const c = makeCopy(repo, 3, (wt) => commitFile(wt, "b.txt", "b\n", "copy b"));
  const tail = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const r = execute(planLanding({ tests: ["node bin/bad.test.mjs"], worktree: c.worktree, branch: c.branch }), {
    repo, worktree: c.worktree, branch: c.branch,
    runTest: () => ({ ok: false, tail }),
  });
  assert.equal(r.landed, false);
  assert.equal(r.decision.land, false);
  assert.match(r.decision.reason, /node bin\/bad\.test\.mjs/);
  const logLines = r.decision.log.split("\n");
  assert.ok(logLines.includes("node bin/bad.test.mjs"), "log names the failing test");
  assert.ok(logLines.includes("line 30") && !logLines.includes("line 10"), "log keeps only the last 20 lines");
  assert.ok(!r.events.some((e) => e.type === "rebase" || e.type === "merge"), "nothing landed");
  assert.equal(fs.existsSync(path.join(repo, "b.txt")), false, "the copy's file never reached main");
}

// landingCounter: only real landings count, and the 10th asks for the full suite.
{
  let state = {};
  for (let i = 1; i < FULL_SUITE_EVERY; i++) {
    const c = landingCounter(state, true);
    state = c.state;
    assert.equal(c.runFullSuite, false, `landing ${i} is not the full-suite one`);
  }
  const tenth = landingCounter(state, true);
  assert.equal(tenth.state.landed, FULL_SUITE_EVERY);
  assert.equal(tenth.runFullSuite, true, "the 10th landing asks for a full suite");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-landrun: tests passed");
