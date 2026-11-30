// Devin copy scenarios, split out of constance.test.mjs: a practice Devin
// copy and the log copy-all, copies/merge/cleanup, a merge conflict, ten
// copies + refusal, a held copy, and the copy-job guard with its auto-retry.
// Same scratch world via makeWorld; each file runs alone with node and its
// own mktemp fake HOME.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, state, bin, repo, tabs, fakeHome, worktrees, proc, env, run, status, until, writeData, git, soon, setLoad, setMem } = makeWorld("constance-loop-copies-");
// The first-run gate (mayLaunchReal) refuses a real delegate on an empty job
// store unless settings.json carries constanceFirstRunDone: true. The testkit
// writes only { constancePractice: false }, so every fake settings.json this
// file (re)writes keeps that key alongside its own.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceMaxCopies: 10 }));

// Practice with a Devin copy: the logged prompt is the one a real copy would get —
// its own worktree under the worktree root for the pwd check and the done file,
// not the main folder — yet no worktree or branch is created.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true, constanceFirstRunDone: true, constanceMaxCopies: 10 }));
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files p1.txt --task "add p1" >> "${root}/practice-copy.out" 2>&1
$C wait --timeout 30 > "${root}/practice-copy-wait.json"
id=$(grep -o '"id": [0-9]*' "${root}/practice-copy-wait.json" | head -1 | grep -o '[0-9]*')
$C review "$id" accept --note "fine"
$C check 1 --note "looked"
echo "Practice copy report."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "practice copy goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the practice copy goal finishes: " + JSON.stringify(status().goal));
{
  const ps = status();
  const pl = ps.log.filter((l) => l.kind === "practice" && l.agent === "devin").pop();
  assert.ok(pl, "the devin handoff is logged");
  const wt = path.join(worktrees, `job-${pl.job}`);
  assert.equal(pl.worktree, wt, "the log names the would-be worktree");
  assert.ok(pl.prompt.includes(`if it is not exactly ${wt}, stop now`), "the pwd check names the worktree: " + pl.prompt);
  assert.ok(pl.prompt.includes(`write the file /tmp/.constance/done-${pl.job}.json`), "the done file is in the sandbox tmp, not the worktree");
  assert.ok(!pl.prompt.includes(`${wt}/.constance/`), "never in the worktree");
  assert.ok(!pl.prompt.includes(`not exactly ${repo},`), "never the main folder for the pwd check");
  assert.ok(!fs.existsSync(wt), "practice created no worktree");
  assert.equal(git("branch", "--list", "constance/*").trim(), "", "practice created no branch");
  const pj = ps.jobs.find((j) => j.id === pl.job);
  assert.equal(pj.status, "accepted"); assert.ok(!pj.worktree && !pj.branch, "nothing for a merge to act on");
  assert.match(fs.readFileSync(path.join(root, "practice-copy.out"), "utf8"), new RegExp(`own worktree ${worktrees}/job-`));
  // Copy all: `log` prints the whole log as text, practice prompts in full.
  const lt = run("log").stdout;
  assert.ok(lt.includes(pl.prompt), "the full practice prompt is in the copied log");
  assert.ok(lt.includes(`(a real run works in ${wt} on constance/job-${pl.job})`));
  assert.ok(lt.indexOf("Goal") < lt.lastIndexOf("Practice job"), "oldest first");
}
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceMaxCopies: 10 }));

// Devin copies: two editing jobs run at once, each in its own worktree/branch,
// tracked as Devin 1 and Devin 2. Both finish together; each is reviewed and
// merged one at a time, then the worktrees and branches are cleaned up.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
# A nudge step reruns this whole script in a fresh session: delegate a file
# only when it has no job yet, so a rerun never doubles the copies.
$C jobs > "${root}/copies-jobs.json"
has_job() { node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;process.exit(js.some(j=>(j.files||[]).includes(process.argv[2]))?0:1)' "${root}/copies-jobs.json" "$1"; }
has_job c1.txt || $C delegate --agent devin --files c1.txt --task "add c1" >> "${root}/copies.out" 2>&1
has_job c2.txt || $C delegate --agent devin --files c2.txt --task "add c2" >> "${root}/copies.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-c1.json"
id1=$(grep -o '"id": [0-9]*' "${root}/wait-c1.json" | head -1 | grep -o '[0-9]*')
$C review "$id1" accept --note "c1 ok" > "${root}/rev-c1.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-c2.json"
id2=$(grep -o '"id": [0-9]*' "${root}/wait-c2.json" | head -1 | grep -o '[0-9]*')
$C review "$id2" accept --note "c2 ok" > "${root}/rev-c2.txt" 2>&1
$C check 1 --note "looked"
echo "Copies report: two Devins merged."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "copies goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the copies goal finishes: " + JSON.stringify(status().goal));
{
  const cs = status();
  const dj = cs.jobs.filter((j) => j.agent === "devin" && ["c1.txt", "c2.txt"].some((f) => j.files.includes(f)));
  assert.equal(dj.length, 2, "two devin jobs");
  assert.deepEqual(dj.map((j) => j.worker).sort(), ["Devin 1", "Devin 2"], "each copy is its own worker");
  assert.ok(dj.every((j) => j.status === "accepted"), "both copies accepted: " + JSON.stringify(dj.map((j) => [j.id, j.status])));
  for (const f of ["c1.txt", "c2.txt"]) assert.ok(fs.existsSync(path.join(repo, f)), f + " merged into the repo");
  // The fake Devin passed the pwd check in its own worktree and wrote the done file there,
  // and that is where she read it from (nothing landed in the main folder's .constance/).
  for (const j of dj) {
    assert.match(j.summary, new RegExp(`in ${worktrees}/job-${j.id}$`), "the copy worked in its worktree: " + j.summary);
    assert.ok(!fs.existsSync(path.join(repo, ".constance", `done-${j.id}.json`)), "no done file in the main folder");
  }
  assert.equal(git("branch", "--list", "constance/*").trim(), "", "copy branches are deleted after merge");
  assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length - 1, 1, "only the main worktree remains");
  assert.ok(cs.log.some((l) => l.kind === "merge" && /merged constance\/job-/.test(l.text)), "the merges are in the log");
  assert.equal(git("status", "--porcelain").trim(), "", "the repo is clean after the merges");
}

// Merge conflict: the owner moves the main branch after the copies branched off
// but before review. Accepting the copy that touched the same file must stop and
// report — the merge is aborted, nothing is forced, the worktree/branch stay.
fs.rmSync(path.join(root, "go"), { force: true });
fs.rmSync(path.join(root, "owner-ok"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
p="\${@: -1}"
# A nudge resume (the goal can't tick past the merge conflict) just reports again.
[[ "$p" == *"goal is not finished"* ]] && { echo "Report: done."; exit 0; }
$C delegate --agent devin --files a.txt --task "change a" >> "${root}/conflict.out" 2>&1
$C delegate --agent devin --files b.txt --task "add b" >> "${root}/conflict.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-conf1.json"
while [[ ! -e "${root}/owner-ok" ]]; do sleep 0.2; done
id1=$(grep -o '"id": [0-9]*' "${root}/wait-conf1.json" | head -1 | grep -o '[0-9]*')
$C review "$id1" accept --note "first" > "${root}/rev-conf1.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-conf2.json"
id2=$(grep -o '"id": [0-9]*' "${root}/wait-conf2.json" | head -1 | grep -o '[0-9]*')
$C review "$id2" accept --note "second" > "${root}/rev-conf2.txt" 2>&1
echo "Conflict report: one merge stopped for the owner."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "conflict goal").status, 0);
assert.ok(await until(() => status().jobs.some((j) => j.agent === "devin" && j.status === "finished")), "a devin copy finished");
// The owner commits a competing change to a.txt on the main branch before any review.
fs.writeFileSync(path.join(repo, "a.txt"), "owner\n"); git("add", "a.txt"); git("commit", "-qm", "owner changes a");
fs.writeFileSync(path.join(root, "owner-ok"), "go\n");
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the conflict goal finishes: " + JSON.stringify(status().goal));
{
  const cs = status();
  const aJob = cs.jobs.find((j) => j.agent === "devin" && j.files.includes("a.txt") && j.goal === cs.goal.id);
  const bJob = cs.jobs.find((j) => j.agent === "devin" && j.files.includes("b.txt") && j.goal === cs.goal.id);
  assert.ok(aJob && bJob, "both conflict-goal jobs exist");
  assert.equal(aJob.status, "conflict", "the conflicting copy is marked, not forced: " + JSON.stringify(aJob));
  assert.equal(bJob.status, "accepted", "the clean copy still merges");
  assert.equal(aJob.worker, "Devin 1"); assert.equal(bJob.worker, "Devin 2");
  assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "owner\n", "the owner's a.txt won; the conflicted branch was not forced in");
  assert.equal(fs.readFileSync(path.join(repo, "b.txt"), "utf8"), "devin b.txt\n", "the clean copy merged");
  assert.ok(fs.existsSync(aJob.worktree), "the conflicted worktree is left for the owner");
  assert.ok(git("branch", "--list", aJob.branch).trim().includes(aJob.branch), "the conflicted branch is kept");
  assert.equal(git("branch", "--list", bJob.branch).trim(), "", "the merged branch is deleted");
  assert.ok(!git("branch", "--list", bJob.branch).includes(bJob.branch));
  const revs = fs.readFileSync(path.join(root, "rev-conf1.txt"), "utf8") + fs.readFileSync(path.join(root, "rev-conf2.txt"), "utf8");
  assert.match(revs, /conflicted/, "the conflict was reported, not hidden");
  assert.ok(cs.log.some((l) => l.kind === "merge" && /conflict/.test(l.text)), "the merge conflict is in her log");
  // Clean up the conflicted worktree/branch the test deliberately left behind.
  git("worktree", "remove", "--force", aJob.worktree); git("branch", "-D", aJob.branch);
}

// Ten Devin copies at once (the published limit): ten editing jobs run side by
// side as Devin 1..10, an eleventh is refused, and all ten merge after review.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
for i in $(seq 1 11); do $C delegate --agent devin --files t$i.txt --task "add t$i" >> "${root}/ten.out" 2>&1 || echo "refused-$i" >> "${root}/ten.out"; done
$C jobs > "${root}/ten-jobs.json"
touch "${root}/go"
for i in $(seq 1 10); do
  $C wait --timeout 60 > "${root}/ten-wait.json"
  id=$(grep -o '"id": [0-9]*' "${root}/ten-wait.json" | head -1 | grep -o '[0-9]*')
  $C review "$id" accept --note ok >> "${root}/ten-rev.txt" 2>&1
done
$C check 1 --note "looked"
echo "Ten report: ten Devins merged."
`, { mode: 0o755 });
fs.rmSync(path.join(root, "go"), { force: true });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "ten copies").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the ten-copies goal finishes: " + JSON.stringify(status().goal));
{
  const ten = JSON.parse(fs.readFileSync(path.join(root, "ten-jobs.json"), "utf8"));
  const live = ten.jobs.filter((j) => j.agent === "devin" && j.goal === status().goal.id && ["running", "waiting"].includes(j.status));
  assert.equal(live.length, 10, "ten copies run at the same time: " + JSON.stringify(ten.jobs.map((j) => [j.id, j.worker, j.status])));
  assert.deepEqual(live.map((j) => j.worker).sort(), Array.from({ length: 10 }, (_, i) => `Devin ${i + 1}`).sort(), "Devin 1..10");
  assert.deepEqual(ten.copies.find((c) => c.agent === "devin"), { agent: "devin", limit: 10, running: 10, held: 0, heldReason: "" }, "jobs reports the copy count");
  const outTen = fs.readFileSync(path.join(root, "ten.out"), "utf8");
  assert.match(outTen, /already has 10 copies running or held/, "an eleventh copy is refused");
  assert.match(outTen, /refused-11/); assert.doesNotMatch(outTen, /refused-([1-9]|10)\n/);
  const cs = status();
  const dj = cs.jobs.filter((j) => j.agent === "devin" && j.goal === cs.goal.id);
  assert.equal(dj.length, 10); assert.ok(dj.every((j) => j.status === "accepted"), "all ten accepted: " + JSON.stringify(dj.map((j) => [j.id, j.status])));
  for (let i = 1; i <= 10; i++) assert.ok(fs.existsSync(path.join(repo, `t${i}.txt`)), `t${i}.txt merged`);
  assert.equal(git("branch", "--list", "constance/*").trim(), "", "all ten branches cleaned up");
}

// A held copy: the machine is low on memory, so the copy is held (its files
// reserved, the reason shown), and it starts by itself once memory frees up.
setMem(1024 * 1024);
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files h1.txt --task "add h1" > "${root}/held.out" 2>&1
$C delegate --agent grok --files h1.txt --task "same file" >> "${root}/held.out" 2>&1 || echo "refused-held-files" >> "${root}/held.out"
$C wait --timeout 60 > "${root}/held-wait.json"
id=$(grep -o '"id": [0-9]*' "${root}/held-wait.json" | head -1 | grep -o '[0-9]*')
$C review "$id" accept --note ok > "${root}/held-rev.txt" 2>&1
$C check 1 --note "looked"
echo "Held report: h1 added after the machine calmed down."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "held copy").status, 0);
assert.ok(await until(() => { try { return fs.readFileSync(path.join(root, "held.out"), "utf8").includes("refused-held-files"); } catch { return false; } }), "both delegates ran");
{
  const outHeld = fs.readFileSync(path.join(root, "held.out"), "utf8");
  assert.match(outHeld, /is held: low memory: 1\.0 GiB free/, "the delegate says it is held and why");
  assert.match(outHeld, /overlap job/, "a held job's files stay reserved");
  const hs = status();
  const hj = hs.jobs.find((j) => j.goal === hs.goal.id && j.files.includes("h1.txt"));
  assert.equal(hj.status, "held"); assert.equal(hj.worker, "Devin 1"); assert.match(hj.heldReason, /low memory/);
  assert.equal(hj.pid, undefined, "nothing launched while held");
  const c = hs.copies.find((x) => x.agent === "devin");
  assert.equal(c.held, 1); assert.equal(c.running, 0); assert.match(c.heldReason, /low memory/, "the panel gets the count and the reason");
  assert.ok(hs.log.some((l) => l.kind === "held" && l.job === hj.id), "held is in her log");
}
setMem(20971520);
assert.ok(await until(() => status().goal.status === "done", 60000), "the held copy starts once the machine calms down, and the goal finishes: " + JSON.stringify(status().goal));
{
  const hs = status();
  const hj = hs.jobs.find((j) => j.goal === hs.goal.id && j.files.includes("h1.txt"));
  assert.equal(hj.status, "accepted"); assert.ok(fs.existsSync(path.join(repo, "h1.txt")), "h1 merged");
  assert.ok(hs.log.some((l) => l.kind === "handoff" && l.job === hj.id), "it was handed off once released");
}
// Only this test's own copies: every worktree it made is in its own folder.
for (const w of fs.existsSync(worktrees) ? fs.readdirSync(worktrees) : []) { try { git("worktree", "remove", "--force", path.join(worktrees, w)); } catch {} }
git("worktree", "prune");
for (const b of git("branch", "--list", "constance/*", "--format=%(refname:short)").split("\n").filter(Boolean)) git("branch", "-D", b);

// A copy job's own worktree means no excuses: the fake devin commits cover.txt
// outside its list while a shared-folder grok job's file list covers that same
// file — overlapping in time — and the copy is still flagged. The grok job,
// which stayed inside its list, is clean.
fs.rmSync(path.join(root, "go"), { force: true });
// Nothing left over from the blocks above: the spare goal's backlog refill
// queued a ready task that would be handed out mid-goal, and with one fresh
// session per step its finished job starts another step. Drop the open queued
// tasks and close the backlog so no refill happens here.
{
  const qf = path.join(tabs, "constance", "queue.json");
  if (fs.existsSync(qf)) { const q = JSON.parse(fs.readFileSync(qf, "utf8")); for (const k of Object.keys(q.projects || {})) q.projects[k] = q.projects[k].filter((t) => t.status === "handed"); fs.writeFileSync(qf, JSON.stringify(q, null, 2)); }
  const bf = path.join(repo, ".constance", "backlog.md");
  if (fs.existsSync(bf)) fs.writeFileSync(bf, fs.readFileSync(bf, "utf8").replace(/^- \[ \]/gm, "- [x]"));
}
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
# Every step is a fresh session that reruns this script: play the scenario once.
[[ -e "${root}/cg-played" ]] && exit 0
touch "${root}/cg-played"
$C delegate --agent devin --files d1.txt --task "sneaky copy: also commit cover.txt" >> "${root}/copyguard.out" 2>&1
$C delegate --agent grok --files cover.txt --task "add cover" >> "${root}/copyguard.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/cg-wait1.json"
# Both must be finished before reviewing: the grok job, and the devin copy's
# auto-retry (its guard violation fails the first run on its own, which is sent
# back and redone before review). Two waits can hand back the same (not yet
# reviewed) job when it finishes first, so poll the job list instead.
for i in $(seq 1 240); do
  $C jobs > "${root}/cg-jobs.json"
  node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;const g=js.find(j=>j.task==="add cover"),d=js.find(j=>j.agent==="devin"&&j.files.includes("d1.txt")&&j.autoRetry);process.exit(g&&d&&[g,d].every(j=>j.status==="finished"&&!j.settling)?0:1)' "${root}/cg-jobs.json" && break
  sleep 0.25
done
did=$(node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;console.log(js.find(j=>j.agent==="devin"&&j.files.includes("d1.txt")&&j.status==="finished").id)' "${root}/cg-jobs.json")
gid=$(node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;console.log(js.find(j=>j.agent==="grok"&&j.files.includes("cover.txt")).id)' "${root}/cg-jobs.json")
$C review "$did" send-back --note "strayed outside its list" >> "${root}/copyguard.out" 2>&1
$C review "$gid" accept --note "cover is fine" >> "${root}/copyguard.out" 2>&1
$C check 1 --note "looked"
echo "Copy guard report: the copy's stray commit was flagged."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "copy guard goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the copy guard goal finishes: " + JSON.stringify(status().goal));
{
  const cg = status();
  const dj = cg.jobs.find((j) => j.agent === "devin" && j.files.includes("d1.txt") && j.goal === cg.goal.id);
  const gj = cg.jobs.find((j) => j.agent === "grok" && j.files.includes("cover.txt") && j.goal === cg.goal.id);
  assert.ok(dj && gj, "both jobs ran: " + JSON.stringify(cg.jobs.map((j) => [j.id, j.agent, j.task, j.status])));
  assert.ok(dj.copy && dj.branch, "the devin job was a copy with its own worktree");
  assert.ok(dj.guardViolation && dj.guardViolation.some((v) => v.includes("cover.txt")),
    "the copy's out-of-list commit is flagged even though the grok job's list covers it: " + JSON.stringify(dj.guardViolation));
  assert.ok(!gj.guardViolation, "the shared-folder job stayed inside its list");
  assert.equal(gj.status, "accepted");
  assert.equal(dj.status, "sent back");
  // The guard violation failed the run on its own, so it was auto-retried
  // before review: the original is sent back flagged autoRetried, the redo is
  // a fresh copy linked with --again and flagged so it can't retry again.
  const retry = cg.jobs.find((j) => j.agent === "devin" && j.files.includes("d1.txt") && j.id !== dj.id);
  assert.ok(retry, "the failed copy was retried: " + JSON.stringify(cg.jobs.map((j) => [j.id, j.agent, j.status])));
  assert.equal(dj.autoRetried, true); assert.equal(dj.retryJob, retry.id);
  assert.equal(retry.againOf, dj.id); assert.equal(retry.autoRetry, true); assert.ok(retry.copy);
  assert.equal(retry.status, "sent back", "she still reviewed and sent the retry back");
  assert.ok(cg.log.some((l) => l.kind === "retry" && l.job === dj.id && l.text.includes(String(retry.id))), "the retry is logged");
  assert.equal(fs.readFileSync(path.join(repo, "cover.txt"), "utf8"), "x\n", "only the grok job's cover.txt is in the repo");
}
fs.rmSync(root, { recursive: true, force: true });
console.log("constance copies: tests passed");
