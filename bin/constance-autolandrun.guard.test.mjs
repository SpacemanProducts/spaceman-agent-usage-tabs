// Constance auto-land landing-hole guards:
//   1. runLanding must not report "merged" when the merge was a no-op
//      ("Already up to date"): with deps.repoHead wired, a merge whose commit
//      equals the pre-merge HEAD is refused as "nothing to merge" — the same
//      guard selfMerge() applies — so reviews.json never gets a merge that
//      isn't this job's.
//   2. deps.rebase is required: without it runLanding refuses with "no rebase
//      step" instead of merging having run the tests only pre-rebase.
//   3. A landing refused with "branch kept moving during landing" is re-armed
//      after CONSTANCE_LAND_REARM_MS, at most LAND_REARM_MAX times per job
//      (rearmLanding/landingRearmDue in constance-landing.mjs), then left for
//      review with the reason kept in mergeError.
// Scratch repos and a fake HOME/state dir live under mktemp — never the real
// home, keyring or state dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.CONSTANCE_LAND_RETRY_MS = "0";

const tmpBase = (() => {
  try { fs.accessSync("/var/tmp", fs.constants.W_OK); return "/var/tmp"; }
  catch { return os.tmpdir(); }
})();
const root = fs.mkdtempSync(path.join(tmpBase, "constance-autolandrun-guard-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

const { runLanding } = await import("./constance-autolandrun.mjs");
const { rearmLanding, landingRearmDue, landRearmMs, LAND_REARM_MAX } = await import("./constance-landing.mjs");

function makeRepo(name) {
  const repo = path.join(root, name);
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.writeFileSync(path.join(repo, "bin", "foo.test.mjs"), "// fake test\n");
  fs.writeFileSync(path.join(repo, "bin", "foo.mjs"), "// fake source\n");
  return repo;
}
const jobFor = (repo) => ({
  dir: repo,
  worktree: repo,
  branch: "constance/job-1",
  guardChecked: true,
  diffInsideFiles: true,
  changedPaths: ["bin/foo.test.mjs"],
});

function makeDeps(over = {}) {
  const out = {
    runSuiteResults: [{ ran: 1, passed: 1, failed: [] }],
    rebaseResult: { ok: true, moved: false },
    mergeResult: { ok: true, commit: "merge-sha-1" },
    calls: { runSuite: 0, withMergeLock: 0, rebase: 0, selfMergeBranch: 0 },
  };
  const deps = {
    settings: {},
    runSuite: async () => { out.calls.runSuite++; return out.runSuiteResults[0]; },
    withMergeLock: (fn) => { out.calls.withMergeLock++; return fn(); },
    rebase: () => { out.calls.rebase++; return out.rebaseResult; },
    selfMergeBranch: () => { out.calls.selfMergeBranch++; return out.mergeResult; },
  };
  return { deps, out };
}

// ---- 1. "Already up to date" is nothing to merge, never a landed merge ----
{
  const repo = makeRepo("uptodate");
  const { deps, out } = makeDeps();
  deps.repoHead = () => "head-before-merge";
  out.mergeResult = { ok: true, commit: "head-before-merge" };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.landed, false, "an already-up-to-date merge must not land");
  assert.equal(r.status, "refused");
  assert.equal(r.reason, "nothing to merge");
  assert.equal(out.calls.selfMergeBranch, 1, "the merge was still attempted once");
}

// Control: a merge commit that differs from the pre-merge HEAD still lands,
// and the guard also holds on the retest path (rebase moved, second hold).
{
  const repo = makeRepo("realmerge");
  const { deps, out } = makeDeps();
  deps.repoHead = () => "head-before-merge";
  out.mergeResult = { ok: true, commit: "new-merge-commit" };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
  assert.equal(r.commit, "new-merge-commit");
}
{
  const repo = makeRepo("moved-uptodate");
  const { deps, out } = makeDeps();
  let n = 0;
  deps.rebase = () => (++n === 1 ? { ok: true, moved: true } : { ok: true, moved: false });
  deps.repoHead = () => "same-head";
  out.mergeResult = { ok: true, commit: "same-head" };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.landed, false, "nothing to merge after a moved rebase either");
  assert.equal(r.reason, "nothing to merge");
  assert.equal(out.calls.runSuite, 2, "the retest still ran before the merge hold");
}
// Without repoHead the guard cannot fire (older injected deps keep working).
{
  const repo = makeRepo("nohead");
  const { deps, out } = makeDeps();
  out.mergeResult = { ok: true, commit: "anything" };
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged");
}

// ---- 2. deps.rebase is required: no rebase step, no merge ---------------
{
  const repo = makeRepo("norebase");
  const { deps, out } = makeDeps();
  delete deps.rebase;
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.landed, false);
  assert.equal(r.status, "refused");
  assert.equal(r.reason, "no rebase step");
  assert.equal(out.calls.selfMergeBranch, 0, "nothing merges without a rebase step");
  assert.equal(out.calls.withMergeLock, 0, "the merge lock is never taken");
}
// deps.rebaseBranch still satisfies the requirement (legacy alias).
{
  const repo = makeRepo("rebasebranch");
  const { deps, out } = makeDeps();
  deps.rebaseBranch = deps.rebase;
  delete deps.rebase;
  const r = await runLanding(jobFor(repo), deps);
  assert.equal(r.status, "merged", "rebaseBranch is accepted as the rebase step");
}

// ---- 3. kept-moving landings re-arm, bounded, then wait for review ------
// Her state layout: <state>/omarchy/agent-usage-tabs/constance/jobs.json.
const cdir = path.join(process.env.XDG_STATE_HOME, "omarchy", "agent-usage-tabs", "constance");
const jobsFile = path.join(cdir, "jobs.json");
const writeJobs = (jobs) => {
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(jobsFile, JSON.stringify({ goal: null, jobs, next: 900, guards: {} }));
};
const jobOf = (id) => JSON.parse(fs.readFileSync(jobsFile, "utf8")).jobs.find((j) => j.id === id);

process.env.CONSTANCE_LAND_REARM_MS = "5000";
assert.equal(landRearmMs(), 5000, "the cooldown env var is honored");
process.env.CONSTANCE_LAND_REARM_MS = "";
assert.equal(landRearmMs(), 60e3, "the default cooldown is 60 s");
process.env.CONSTANCE_LAND_REARM_MS = "5000";

const tried = { id: 1, agent: "devin", worker: "devin-1", branch: "constance/job-1",
  status: "finished", selfMergeTried: true };
writeJobs([tried]);

// First kept-moving refusal: one re-arm recorded with a cooldown timestamp.
{
  const before = Date.now();
  const r = rearmLanding(1, "branch kept moving during landing");
  assert.equal(r.rearmed, true);
  assert.equal(r.waitMs, 5000);
  const j = jobOf(1);
  assert.equal(j.landRearms, 1);
  assert.ok(j.landRearmAt >= before + 5000 && j.landRearmAt <= Date.now() + 5000, "cooldown lands ~5 s out");
  assert.equal(j.mergeError, "branch kept moving during landing", "the reason is kept for review");
}
// landingRearmDue: not due during the cooldown, due once it passes, never
// once the re-arm cap is spent or while a merge is running.
{
  const j = jobOf(1);
  assert.equal(landingRearmDue(j, j.landRearmAt - 1), false, "cooldown not over");
  assert.equal(landingRearmDue(j, j.landRearmAt), true, "cooldown over, re-arms remain");
  assert.equal(landingRearmDue({ ...j, selfMerging: true }, j.landRearmAt + 1), false, "a running merge is not due");
  assert.equal(landingRearmDue({ ...j, landRearms: LAND_REARM_MAX }, j.landRearmAt + 1), false, "cap reached");
  assert.equal(landingRearmDue({ ...j, selfMergeTried: false }, j.landRearmAt + 1), false, "never tried");
}
// Second kept-moving refusal re-arms again (max LAND_REARM_MAX re-arms).
{
  const r = rearmLanding(1, "branch kept moving during landing");
  assert.equal(r.rearmed, true);
  assert.equal(jobOf(1).landRearms, 2);
}
// Third refusal: the cap is spent — the job is left finished for review with
// the reason in mergeError and no further re-arm fields change.
{
  const r = rearmLanding(1, "branch kept moving during landing");
  assert.equal(r.rearmed, false);
  const j = jobOf(1);
  assert.equal(j.landRearms, 2, "no re-arm past the cap");
  assert.equal(j.mergeError, "branch kept moving during landing");
  assert.equal(j.status, "finished", "it waits for the normal review");
}
// A job that is not finished (already reviewed/merged) is never re-armed.
{
  writeJobs([{ ...tried, id: 2, status: "merged" }]);
  const r = rearmLanding(2, "branch kept moving during landing");
  assert.equal(r.rearmed, false);
  assert.equal(jobOf(2).landRearms, undefined);
}
// An unknown job id is a no-op, not a crash.
assert.deepEqual(rearmLanding(999, "branch kept moving during landing"), { rearmed: false });

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-autolandrun.guard: tests passed");
