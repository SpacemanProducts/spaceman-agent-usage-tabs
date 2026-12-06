// End-to-end walls and queue edge cases, split out of constance.test.mjs:
// Claude's own limit wall pauses the goal and the driver resumes her by itself
// after the stated reset plus the grace; a copy whose done file reports failing
// tests is auto-retried once; an empty ready queue refills from the backlog on
// review accept; and `batchreview` confirms or reverts self-merged jobs in one
// verdict pass. Self-contained: its own makeWorld, its own fake HOME and
// scratch under /var/tmp (see constance-testkit.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, bin, repo, tabs, env, run, status, until, writeData } = makeWorld("constance-walls-");

// The driver sleeps real minutes between its checks (the wall pause's 60 s
// ticks, the sweep's WAIT_TICK_MS, the watcher's intervals). A tiny preload
// scales setTimeout and setInterval in every node child ~20x via NODE_OPTIONS,
// so those waits elapse in seconds; Date.now() is untouched, so wall.json's
// stated reset and its 60 s resume grace still run on the real clock and every
// assert still holds.
const timeScale = path.join(root, "time-scale.cjs");
fs.writeFileSync(timeScale, `const F = 0.05;
const st = globalThis.setTimeout, si = globalThis.setInterval;
const patch = (real) => function (cb, ms, ...a) {
  return typeof cb === "function" && typeof ms === "number" ? real(cb, ms * F, ...a) : real(cb, ms, ...a);
};
globalThis.setTimeout = patch(st);
globalThis.setInterval = patch(si);
`);
env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require ${timeScale}`].filter(Boolean).join(" ");

// Self-merge (which the backlog refill and the batch review need) only fires
// when the project names a real test command: the rules carry one up front.
// It runs in the suite sandbox, so it must pass there.
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "Never touch generated files.\ntest: test -f a.txt\n");
// The fake repo has no .test.mjs files, so auto-land refuses every bk job with
// "no affected tests ran". Turn it off so selfMerge takes the whole-suite path
// ("test: test -f a.txt" in rules.md).
{
  const settingsFile = path.join(tabs, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  settings.constanceAutoLand = false;
  settings.constanceFirstRunDone = true;
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}

// Claude's own limit wall: the exit writes wall.json, the goal pauses, and the
// driver resumes her once the stated reset plus the 60 s grace has passed —
// without asking the owner and without waiting on a fresh reading. The stated
// reset has minute precision and statedReset accepts one up to 60 s in the
// past, so naming the CURRENT UTC minute keeps the real-clock wait under a
// minute (until + grace is the next minute boundary) instead of minutes.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo run >> "${root}/wall-resume-runs"
echo "$@" > "${root}/wall-resume-args-$(wc -l < "${root}/wall-resume-runs")"
if [[ "$(wc -l < "${root}/wall-resume-runs")" == "1" ]]; then
  echo "You've hit your 5-hour limit · resets $(date -u '+%-I:%M%p') (UTC)"
  exit 1
fi
node ${CLI} check 1 --note "done after the reset" >> "${root}/wall-resume.out" 2>&1
echo "Wall report: resumed after the reset."
exit 0
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "wall resume goal").status, 0);
assert.ok(await until(() => { const g = status().goal; return g && g.status === "paused" && /hit its limit/.test(g.pauseReason || ""); }, 30000), "the wall exit pauses the goal: " + JSON.stringify(status().goal));
assert.ok(await until(() => status().goal && status().goal.status === "done", 360000), "the wall-paused goal resumes by itself: " + JSON.stringify(status().goal));
{
  assert.equal(fs.readFileSync(path.join(root, "wall-resume-runs"), "utf8").trim().split("\n").length, 2, "one wall exit, one resume — no retries into the wall");
  const wl = status().log.filter((l) => l.kind === "resumed").pop();
  assert.ok(wl && /stated reset/.test(wl.text), "the wall resume is logged: " + JSON.stringify(wl));
  // The resume is a fresh session that picks up from the handoff file, told why.
  const a1 = fs.readFileSync(path.join(root, "wall-resume-args-1"), "utf8"), a2 = fs.readFileSync(path.join(root, "wall-resume-args-2"), "utf8");
  assert.doesNotMatch(a2, /--resume/);
  assert.notEqual(a1.match(/--session-id (\S+)/)[1], a2.match(/--session-id (\S+)/)[1], "a new session after the wall");
  assert.match(a2, /Picking up after step 1 \(plan\), which ended: her limit wall/);
  assert.match(a2, /# Handoff: wall resume goal/);
}


// Auto-retry: a copy whose done file reports failing tests failed on its own,
// so it is retried once on a fresh copy before review — the original is sent
// back flagged autoRetried, the redo is linked with --again and flagged so it
// can never retry itself. (A worker's test claim only ever makes it redo work;
// whether the redo self-merges is the project's real suite's call, so the
// brain reviews it finished or merged.)
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files ar1.txt --task "add ar1 failtests" >> "${root}/ar.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/ar-wait.json"
$C jobs > "${root}/ar-jobs.json"
id=$(node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;console.log(js.find(j=>j.files.includes("ar1.txt")&&j.autoRetry&&["finished","merged"].includes(j.status)).id)' "${root}/ar-jobs.json")
$C review "$id" accept --note "ok" >> "${root}/ar.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "AR report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "auto retry goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the auto-retry goal finishes: " + JSON.stringify(status().goal));
{
  const ar = status();
  const mine = ar.jobs.filter((j) => j.goal === ar.goal.id && j.files.includes("ar1.txt"));
  assert.equal(mine.length, 2, "the failed copy plus exactly one retry: " + JSON.stringify(mine.map((j) => [j.id, j.status])));
  const orig = mine.find((j) => !j.againOf), redo = mine.find((j) => j.againOf != null);
  assert.ok(orig && redo, "one original, one linked redo");
  assert.equal(orig.status, "sent back"); assert.equal(orig.autoRetried, true); assert.equal(orig.retryJob, redo.id);
  assert.equal(redo.autoRetry, true); assert.equal(redo.againOf, orig.id); assert.equal(redo.status, "accepted");
  assert.ok(ar.log.some((l) => l.kind === "retry" && l.job === orig.id), "the retry is logged: " + JSON.stringify(ar.log.filter((l) => l.kind === "retry")));
}

// Backlog refill: with the ready queue empty and a copy slot free, the sweep
// queues open backlog items; the next review accept hands the queued task to
// the same agent and the backlog item is tagged with the new job's id.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C backlog add --kind docs --text "write the refill notes" --files rf1.txt >> "${root}/rf.out" 2>&1
$C delegate --agent devin --files rf0.txt --task "add rf0 selfmerge" >> "${root}/rf.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/rf-wait1.json"
id1=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/rf-wait1.json")
$C review "$id1" accept --note "ok" >> "${root}/rf.out" 2>&1
$C wait --timeout 60 > "${root}/rf-wait2.json"
id2=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/rf-wait2.json")
$C review "$id2" accept --note "ok" >> "${root}/rf.out" 2>&1
$C jobs > "${root}/rf-jobs.json"
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "RF report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "backlog refill goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 120000), "the refill goal finishes: " + JSON.stringify(status().goal));
{
  const rf = status();
  const rf1 = rf.jobs.filter((j) => j.goal === rf.goal.id && j.files.includes("rf1.txt"));
  assert.equal(rf1.length, 1, "the backlog item became exactly one job: " + JSON.stringify(rf.jobs.map((j) => [j.id, j.task, j.status])));
  assert.equal(rf1[0].task, "write the refill notes"); assert.equal(rf1[0].status, "accepted");
  assert.match(fs.readFileSync(path.join(repo, ".constance", "backlog.md"), "utf8"), /write the refill notes.*\(job \d+\)/, "the backlog item is tagged with the job id");
  assert.ok(rf.log.some((l) => l.kind === "note" && /Ready queue refilled from the backlog/.test(l.text)), "the refill is logged");
}

// Batch review: `batchreview` prints one prompt for up to five merged,
// unreviewed jobs; `--apply` parses the verdict reply — ok confirms the merge,
// fail reverts it through the same path `review` send-back uses. The file
// names carry "merge" on purpose: riskOf() flags them, so the jobs stay in
// the lead's batch instead of being diverted to a free agent's first review.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files bkmerge1.txt --task "add bkmerge1 selfmerge" >> "${root}/bk.out" 2>&1
$C delegate --agent devin --files bkmerge2.txt --task "add bkmerge2 selfmerge" >> "${root}/bk.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/bk-wait1.json"
$C wait --timeout 60 > "${root}/bk-wait2.json"
# Each self-merge lands in a detached child after its job finishes, so wait
# returning says nothing about both being merged yet: poll until they are.
for i in $(seq 1 120); do
  $C jobs > "${root}/bk-jobs-pre.json"
  node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;process.exit(js.filter(j=>j.status==="merged"&&/bkmerge[12]/.test(j.files.join())).length===2?0:1)' "${root}/bk-jobs-pre.json" && break
  sleep 0.5
done
$C batchreview > "${root}/bk-prompt.txt" 2>&1
node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;const id=(f)=>js.find(j=>j.status==="merged"&&j.files.includes(f)).id;require("fs").writeFileSync(process.argv[2],id("bkmerge1.txt")+" ok\\n"+id("bkmerge2.txt")+" fail: sloppy diff\\n")' "${root}/bk-jobs-pre.json" "${root}/bk-verdicts.txt"
$C batchreview --apply "${root}/bk-verdicts.txt" >> "${root}/bk.out" 2>&1
$C jobs > "${root}/bk-jobs.json"
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "BK report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "batch review goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 120000), "the batch review goal finishes: " + JSON.stringify(status().goal));
{
  const bk = status();
  const prompt = fs.readFileSync(path.join(root, "bk-prompt.txt"), "utf8");
  assert.match(prompt, /Review these 2 merged jobs/, "the batch prompt covers both: " + prompt.slice(0, 200));
  assert.match(prompt, /<job id> ok/);
  const mine = bk.jobs.filter((j) => j.goal === bk.goal.id && ["bkmerge1.txt", "bkmerge2.txt"].some((f) => j.files.includes(f)));
  assert.equal(mine.length, 2);
  const ok = mine.find((j) => j.files.includes("bkmerge1.txt")), bad = mine.find((j) => j.files.includes("bkmerge2.txt"));
  assert.equal(ok.status, "accepted", "the ok verdict confirmed the merge");
  assert.equal(bad.status, "sent back"); assert.ok(bad.revertedAt, "the fail verdict reverted the merge");
  assert.ok(fs.existsSync(path.join(repo, "bkmerge1.txt")), "the confirmed job's file stayed");
  assert.ok(!fs.existsSync(path.join(repo, "bkmerge2.txt")), "the reverted job's file is gone");
  const pend = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "reviews.json"), "utf8"));
  assert.deepEqual(pend.pending.filter((p) => mine.some((j) => j.id === p.job)), [], "no batch job left pending");
  assert.ok(pend.reviewed.some((p) => p.job === ok.id && p.verdict === "ok"), "the ok verdict is recorded");
  assert.ok(pend.reviewed.some((p) => p.job === bad.id && p.verdict === "reverted"), "the revert is recorded");
  assert.ok(bk.log.some((l) => l.kind === "review" && /batch review: sloppy diff/.test(l.text)), "the batch verdicts are logged");
}
fs.rmSync(root, { recursive: true, force: true });
console.log("constance-walls: tests passed");
