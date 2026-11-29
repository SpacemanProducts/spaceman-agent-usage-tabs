// End to end in a scratch state dir and repo, with fake `claude` and `grok` on PATH: a goal starts the
// driver, "Constance" (the fake claude) hands a task to grok, grok writes its done file and commits,
// wait returns it for review, she accepts it and reports. Also: busy files are refused, an unavailable
// agent is refused, Stop halts everything, and a restart picks the goal back up.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, state, bin, repo, tabs, fakeHome, worktrees, proc, env, run, status, until, writeData, git, soon, setLoad, setMem } = makeWorld("constance-core-");

// The testkit's settings.json predates the first-run gate; mark it done so the
// first real delegate isn't refused. Every later rewrite keeps the key too.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));

assert.equal(run("start", "--dir", repo, "--goal", "add b").status, 0);
assert.match(run("start", "--dir", repo, "--goal", "other").stderr, /already on a goal/, "one goal at a time");
assert.ok(await until(() => status().goal.status === "done"), "the goal finishes: " + JSON.stringify(status().goal));
const s = status();
assert.equal(s.jobs.length, 2);
assert.equal(s.jobs[0].agent, "grok"); assert.equal(s.jobs[0].status, "accepted");
assert.equal(s.jobs[0].summary, "cause: a.txt has no b"); assert.deepEqual(s.jobs[0].files, [], "the first handoff was read-only");
assert.equal(s.jobs[1].agent, "grok"); assert.equal(s.jobs[1].status, "accepted"); assert.equal(s.jobs[1].summary, "added b");
const out = fs.readFileSync(path.join(root, "brain.out"), "utf8");
// Every job ran inside the sandbox: its home was empty, so the marker in the owner's home wasn't there.
assert.match(fs.readFileSync(s.jobs[1].log, "utf8"), /sandboxed=yes/, "the job ran sandboxed");
assert.match(out, /refused-busy/, "two jobs never share files"); assert.match(out, /overlap job 2/);
assert.match(out, /refused-copilot/, "an agent near its limit is never tasked");
assert.match(out, /refused-constance/, "no worker is ever given a .constance/ file (finding 3)");
assert.match(out, /Only Constance writes \.constance\/rules\.md/);
const w = JSON.parse(fs.readFileSync(path.join(root, "wait.json"), "utf8"));
assert.equal(w.review.id, 1); assert.deepEqual(w.review.changedFiles, [], "a read-only job changes nothing");
const w2 = JSON.parse(fs.readFileSync(path.join(root, "wait2.json"), "utf8"));
assert.equal(w2.review.id, 2); assert.deepEqual(w2.review.changedFiles, ["b.txt"]);
const args = fs.readFileSync(path.join(root, "claude-args"), "utf8");
assert.match(args, /--model opus/); assert.match(args, /--dangerously-skip-permissions/); assert.match(args, /--session-id/);
assert.match(s.goal.report, /Report: b added/);
const kinds = s.log.map((l) => l.kind);
assert.equal(kinds[0], "goal"); assert.equal(kinds.at(-1), "report");
assert.equal(kinds.filter((k) => k === "handoff").length, 2, "two handoffs: investigate, then fix");
assert.equal(kinds.filter((k) => k === "returned").length, 2);
assert.equal(kinds.filter((k) => k === "review").length, 2);
assert.match(fs.readFileSync(path.join(repo, ".git/info/exclude"), "utf8"), /^\.constance\/$/m, "done files are never committed");
assert.equal(git("status", "--porcelain").trim(), "", "the repo is clean afterwards");

// Stop: a running job and Constance halt at once. A fake claude that delegates then hangs.
fs.rmSync(path.join(root, "go"));
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\nnode ${CLI} delegate --agent grok --files d.txt --task d >/dev/null 2>&1\nsleep 300\n`, { mode: 0o755 });
assert.equal(run("start", "--dir", repo, "--goal", "second").status, 0);
assert.ok(await until(() => status().jobs.some((j) => j.status === "running")), "the job runs");
const g = status().goal, job = status().jobs.find((j) => j.status === "running");
// Token meter: before Grok records anything the worker is "can't tell"; once its session (in the
// project folder, started during the job) is in Grok's usage records, the background rescan
// matches it and status shows the count, live.
{
  const t0 = status().tokens;
  assert.deepEqual(t0.workers.map((w) => w.text), ["Grok  can't tell"], "no session yet: can't tell, never a guess");
  const sess = path.join(fakeHome, ".grok", "sessions", "ws", "grok-e2e");
  fs.mkdirSync(sess, { recursive: true });
  fs.writeFileSync(path.join(sess, "summary.json"), JSON.stringify({ info: { cwd: repo } }));
  fs.writeFileSync(path.join(sess, "usage.json"), JSON.stringify({ sessionId: "grok-e2e", turns: [
    { endedAt: new Date().toISOString(), modelUsage: { m: { inputTokens: 1000, cachedReadTokens: 0, outputTokens: 234, cacheCreationTokens: 0 } } }] }));
  assert.ok(await until(() => status().tokens.workers[0]?.tokens === 1234, 15000), "the running worker's tokens show: " + JSON.stringify(status().tokens));
  const t1 = status().tokens;
  assert.equal(t1.workers[0].text, "Grok  1.2K tokens");
  assert.match(t1.line, /^This goal 1\.2K \(Grok 1\.2K\) · Today /);
}
// A restart: the driver dies, recover brings it back on the same goal (and her session resumes).
process.kill(-g.driverPid, "SIGKILL");
await until(() => { try { process.kill(g.driverPid, 0); return false; } catch { return true; } }, 3000);
assert.equal(run("recover").stdout.trim(), "restarted");
assert.ok(await until(() => status().goal.driverPid !== g.driverPid), "a new driver picks the goal up");
assert.equal(run("stop").status, 0);
const after = status();
assert.equal(after.goal.status, "stopped"); assert.equal(after.jobs.find((j) => j.id === job.id).status, "stopped");
assert.equal(after.jobs.find((j) => j.id === job.id).tokens.n, 1234, "a stopped worker keeps its count");
assert.deepEqual(after.tokens.workers, [], "no worker lines once nothing runs");
assert.ok(await until(() => { try { process.kill(job.pid, 0); return false; } catch { return true; } }, 5000), "the agent process is gone");
assert.ok(await until(() => { try { process.kill(g.brainPid, 0); return false; } catch { return true; } }, 5000), "Constance is gone");
assert.match(run("delegate", "--agent", "grok", "--files", "e", "--task", "e").stderr, /No goal is running/, "nothing is handed out after Stop");
assert.equal(run("recover").stdout.trim(), "ok", "a stopped goal stays stopped");

// Her own limit: at 90% of the session the driver pauses instead of starting her.
writeData(0.92);
assert.equal(run("start", "--dir", repo, "--goal", "third").status, 0);
assert.ok(await until(() => status().goal.status === "paused"), "paused at her own limit");
assert.match(status().goal.pauseReason, /Session at 92%/);
run("stop");

// Practice mode (the panel switch, on by default): she plans and delegates as usual, but nothing
// launches and nothing changes — each handoff lands in the log with the agent, the reason and the
// full prompt, and the job is born finished so she can still review it.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true, constanceFirstRunDone: true }));
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent grok --files z.txt --task "add z" >> "${root}/practice.out" 2>&1
$C delegate --agent grok --task "summarize a.txt in a few lines" >> "${root}/practice.out" 2>&1
$C wait --timeout 30 > "${root}/practice-wait.json"
$C review 4 accept --note "fine"
$C wait --timeout 30 > "${root}/practice-wait2.json"
$C review 5 accept --note "fine"
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Practice report: two pieces planned, nothing launched."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "practice goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the practice goal finishes: " + JSON.stringify(status().goal));
{
  const ps = status();
  assert.equal(ps.practice, true, "status reports practice mode");
  assert.ok(!ps.goal.nudges, "practice mode never nudges an unfinished goal");
  assert.equal(ps.jobs.length, 2);
  assert.ok(ps.jobs.every((j) => j.status === "accepted" && /practice run/.test(j.summary)), "practice jobs are born finished and reviewed");
  assert.deepEqual(ps.jobs.map((j) => j.files), [["z.txt"], []], "one editing and one read-only handoff");
  const plogs = ps.log.filter((l) => l.kind === "practice");
  assert.equal(plogs.length, 2, "every handoff prompt is logged");
  assert.equal(plogs[0].agent, "grok");
  assert.match(plogs[0].reason, /under its limits/, "the log says why she picked that agent");
  assert.ok(plogs[0].prompt.includes("Check:") && plogs[0].prompt.includes("done-"), "the full prompt is in the log");
  assert.equal(plogs[1].agent, "grok"); assert.deepEqual(plogs[1].files, []);
  assert.ok(!fs.existsSync(path.join(repo, "z.txt")), "practice launched nothing");
  assert.equal(git("status", "--porcelain").trim(), "", "practice changed no files");
  assert.match(ps.goal.report, /Practice report/);
}

// Model fallback: Opus isn't allowed on this plan, so she drops to Sonnet, says so in the log and
// starts the goal over on the new model instead of failing.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
if [[ "$*" == *"--model opus"* && "$*" == *"fallback goal"* ]]; then
  echo "There's an issue with the selected model (opus). It may not exist or you may not have access to it." >&2
  exit 1
fi
echo "$@" > "${root}/claude-args-fallback"
C="node ${CLI}"
$C delegate --agent grok --files f.txt --task "add f" >> "${root}/brain2.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-fallback.json"
$C review 6 accept --note "ok"
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Fallback report: done on sonnet."
`, { mode: 0o755 });
assert.equal(run("start", "--dir", repo, "--goal", "fallback goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the fallback goal finishes: " + JSON.stringify(status().goal));
{
  const fs2 = status();
  assert.equal(fs2.goal.model, "sonnet", "she dropped to the best allowed model");
  const mlog = fs2.log.find((l) => l.kind === "model");
  assert.ok(mlog && /Opus/.test(mlog.text) && /Sonnet/.test(mlog.text), "the switch is in the log: " + JSON.stringify(mlog));
  assert.match(fs.readFileSync(path.join(root, "claude-args-fallback"), "utf8"), /--model sonnet/, "the retry ran on sonnet");
  assert.match(fs2.goal.report, /Fallback report/);
  assert.equal(fs2.jobs.find((j) => j.id === 6).status, "accepted", "the delegated job still ran and was reviewed");
}

// Claude's own "hit your limit" exit is a pause until the time it states, never a failure:
// wall.json is written, the goal waits paused (the reading in data.json looks fine, and
// still can't resume her), and nothing counts as a failed run.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo run >> "${root}/limit-runs"
echo "You've hit your 5-hour limit · resets 5:50pm (America/New_York)"
exit 1
`, { mode: 0o755 });
assert.equal(run("start", "--dir", repo, "--goal", "limit goal").status, 0);
const wallPath = path.join(tabs, "constance", "wall.json");
assert.ok(await until(() => fs.existsSync(wallPath) && status().goal.status === "paused"), "a limit exit pauses the goal: " + JSON.stringify(status().goal));
{
  const ls = status();
  const wall = JSON.parse(fs.readFileSync(wallPath, "utf8"));
  assert.equal(wall.stated, true); assert.ok(wall.until > Date.now(), "until the stated reset time");
  assert.match(ls.goal.pauseReason, /hit its limit/);
  assert.equal(ls.pace.mode, "stop", "pace honors the wall over a low reading"); assert.equal(ls.pace.hard, true);
  assert.ok(!ls.log.some((l) => l.kind === "failed" && l.at > wall.at - 5000), "no failure logged");
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(fs.readFileSync(path.join(root, "limit-runs"), "utf8").trim().split("\n").length, 1, "no retries into the wall");
}
assert.equal(run("stop").status, 0);
fs.rmSync(wallPath);

// Learning layer + guardrails: the lessons file seeded itself, every handoff
// prompt carries the project rules and the guardrail block, and a run that
// leaves a stray file is caught after it finishes — restored, lesson logged,
// strike counted, and the agent is capped to smaller tasks.
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "Never touch generated files.\n");
// The owner's own uncommitted note, there before the run: never flagged, never touched.
fs.writeFileSync(path.join(repo, "owner-notes.txt"), "mine\n");
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo "$@" > "${root}/claude-args-guard"
C="node ${CLI}"
$C delegate --agent grok --files g.txt --task "add g" >> "${root}/guard.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-guard.json"
$C review 7 accept --note "ok despite the stray"
$C delegate --agent grok --files a.txt,b.txt,c.txt,d.txt --task "too big" >> "${root}/guard.out" 2>&1 || echo "refused-cap" >> "${root}/guard.out"
$C lesson "always check for stray files before reporting" >> "${root}/guard.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Guard report: one violation caught."
`, { mode: 0o755 });
assert.equal(run("start", "--dir", repo, "--goal", "guard goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the guard goal finishes: " + JSON.stringify(status().goal));
{
  const gs = status();
  const job7 = gs.jobs.find((j) => j.id === 7);
  assert.ok(job7, "job 7 exists");
  assert.ok(Array.isArray(job7.guardViolation) && job7.guardViolation.some((v) => v.includes("evil.txt")), "the stray file is flagged: " + JSON.stringify(job7.guardViolation));
  assert.equal(gs.guards.grok.strikes, 1, "one strike counted");
  assert.equal(job7.status, "accepted", "she still reviewed and accepted it");
  assert.ok(fs.existsSync(path.join(repo, "evil.txt")), "the guard never deletes: the stray file is left for the owner");
  assert.ok(!job7.guardViolation.some((v) => v.includes("owner-notes.txt")), "the owner's earlier work is not blamed on the agent");
  assert.equal(fs.readFileSync(path.join(repo, "owner-notes.txt"), "utf8"), "mine\n", "the owner's file is untouched");
  assert.ok(gs.log.some((l) => l.kind === "guard" && /left in place for you to check: evil\.txt/.test(l.text)), "the log says what was left in place");
  assert.ok(fs.existsSync(path.join(repo, "g.txt")), "the allowed commit was left alone");
  fs.rmSync(path.join(repo, "evil.txt")); fs.rmSync(path.join(repo, "owner-notes.txt"));
  assert.match(fs.readFileSync(path.join(root, "guard.out"), "utf8"), /refused-cap/, "a 4-file job is refused after one strike");
  const kinds = gs.log.map((l) => l.kind);
  assert.ok(kinds.includes("guard"), "a guard event is in the log");
  assert.ok(kinds.includes("lesson"), "the lesson command logged");
  // The handoff prompt carried the project rules and the guardrail block.
  const stored = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "jobs.json"), "utf8"));
  const p7 = stored.jobs.find((j) => j.id === 7).prompt;
  assert.match(p7, /Never touch generated files/, "project rules are in the handoff");
  assert.match(p7, /Guardrails:/, "guardrails are in the handoff");
  assert.match(p7, /rm -rf/, "the hard bans are in the handoff");
  assert.match(p7, /g\.txt/, "the allowed-files list names g.txt");
  // Lessons: seeded file exists, the violation lesson was appended, her own too.
  const lessons = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "lessons.json"), "utf8")).lessons;
  assert.ok(lessons.length >= 9, "seeded lessons are there");
  assert.ok(lessons.some((l) => l.includes("broke a guardrail")), "the violation became a lesson");
  assert.ok(lessons.includes("always check for stray files before reporting"), "her lesson command worked");
  // Her first message carried the lessons and the project rules.
  assert.match(fs.readFileSync(path.join(root, "claude-args-guard"), "utf8"), /Lessons from your earlier goals/);
  assert.match(fs.readFileSync(path.join(root, "claude-args-guard"), "utf8"), /Never touch generated files/);
}

// The ready queue for real: she queues two tasks while planning, accepts the
// running job, and the next queued task is handed to the same agent by itself —
// twice — until the queue is empty. `queue rm` drops one first.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C queue --task "add h" --files h.txt >> "${root}/queue.out" 2>&1
$C queue --task "add i" --files i.txt >> "${root}/queue.out" 2>&1
$C queue --task "add j" --files j.txt --agent copilot >> "${root}/queue.out" 2>&1
$C queue rm 3 >> "${root}/queue.out" 2>&1
$C queue >> "${root}/queue.out" 2>&1
$C delegate --agent grok --files q.txt --task "add q" >> "${root}/queue.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-q1.json"
id1=$(grep -o '"id": [0-9]*' "${root}/wait-q1.json" | head -1 | grep -o '[0-9]*')
$C review "$id1" accept --note "ok" > "${root}/review-q1.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-q2.json"
id2=$(grep -o '"id": [0-9]*' "${root}/wait-q2.json" | head -1 | grep -o '[0-9]*')
$C review "$id2" accept --note "ok" > "${root}/review-q2.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-q3.json"
id3=$(grep -o '"id": [0-9]*' "${root}/wait-q3.json" | head -1 | grep -o '[0-9]*')
$C review "$id3" accept --note "ok" > "${root}/review-q3.txt" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Queue report: q, h and i all done."
`, { mode: 0o755 });
assert.equal(run("start", "--dir", repo, "--goal", "queue goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the queue goal finishes: " + JSON.stringify(status().goal));
{
  const qs = status();
  // Since 1.50.0 fillSlots() hands ready tasks to any free copy slot on every
  // sweep, so job ids and agents are not the old accept-only order — look jobs
  // up by task text and check each queued task was handed out exactly once.
  const goalJobs = qs.jobs.filter((j) => j.goal === qs.goal.id);
  for (const task of ["add q", "add h", "add i"]) {
    const matches = goalJobs.filter((j) => j.task === task);
    assert.equal(matches.length, 1, `"${task}" was handed out exactly once: ` + JSON.stringify(goalJobs.map((j) => [j.id, j.task, j.status])));
    assert.equal(matches[0].status, "accepted");
  }
  assert.equal(goalJobs.length, 3, "exactly three jobs: the delegate plus two auto-handed");
  assert.ok(!goalJobs.some((j) => j.task === "add j"), "the removed task was never handed out");
  const qout = fs.readFileSync(path.join(root, "queue.out"), "utf8");
  assert.match(qout, /Queued as task 1/, "first queued task got id 1");
  assert.match(qout, /removed/, "queue rm worked");
  // The listing itself is racy now: fillSlots may already have handed h and i
  // to free copy slots before `queue` prints it (it can even be empty).
  assert.doesNotMatch(qout, /add j/, "the removed task is gone");
  for (const f of ["review-q1.txt", "review-q2.txt", "review-q3.txt"])
    assert.match(fs.readFileSync(path.join(root, f), "utf8"), /Job \d+ accepted/, f + " shows its job was accepted");
  const w1 = JSON.parse(fs.readFileSync(path.join(root, "wait-q1.json"), "utf8"));
  assert.ok(w1.review, "wait returned a job to review");
  assert.deepEqual(w1.review.queue, [], "fillSlots had already emptied the ready queue");
  assert.equal(qs.queue.length, 0, "status reports an empty queue once all are handed");
  for (const f of ["q.txt", "h.txt", "i.txt"]) assert.ok(fs.existsSync(path.join(repo, f)), f + " exists");
  assert.equal(git("status", "--porcelain").trim(), "", "the repo is clean: every auto-handed job stayed in its files");
  const qlog = qs.log.filter((l) => /Ready queue/.test(l.text || ""));
  assert.ok(qlog.length >= 3, "queue events are in the log: " + qlog.length);
}

// Guard wiring, end to end: an agent that tries to commit a file outside its
// list can't (its git data is read-only, finding 1); the stray file is a
// violation, left in place and reported, and Constance never commits it; a
// folder the owner makes in the home folder while a job runs is only a
// guard-notice (no strike, no lesson); and a job that exits without its done
// file records an "exit" finish signal.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent grok --files ok1.txt --task "sneaky commit: also add ok1" >> "${root}/guard2.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-sneaky.json"
id1=$(grep -o '"id": [0-9]*' "${root}/wait-sneaky.json" | head -1 | grep -o '[0-9]*')
$C review "$id1" accept --note "ok" >> "${root}/guard2.out" 2>&1
$C delegate --agent grok --files nb.txt --task "add nb" >> "${root}/guard2.out" 2>&1
mkdir -p "${root}/home/owner-made-this"
$C wait --timeout 30 > "${root}/wait-nb.json"
id2=$(grep -o '"id": [0-9]*' "${root}/wait-nb.json" | head -1 | grep -o '[0-9]*')
$C review "$id2" accept --note "ok" >> "${root}/guard2.out" 2>&1
$C delegate --agent grok --task "exit now" >> "${root}/guard2.out" 2>&1
$C wait --timeout 30 > "${root}/wait-exit.json"
id3=$(grep -o '"id": [0-9]*' "${root}/wait-exit.json" | head -1 | grep -o '[0-9]*')
$C review "$id3" accept --note "ok" >> "${root}/guard2.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Guard2 report: all three checked."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "guard wiring goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the guard wiring goal finishes: " + JSON.stringify(status().goal));
{
  const gs2 = status();
  const mine2 = gs2.jobs.filter((j) => j.goal === gs2.goal.id);
  const sneaky = mine2.find((j) => /sneaky commit/.test(j.task));
  const nb = mine2.find((j) => j.task === "add nb");
  const ex = mine2.find((j) => /exit now/.test(j.task));
  assert.ok(sneaky && nb && ex, "all three jobs ran: " + JSON.stringify(mine2.map((j) => [j.id, j.task, j.status])));
  assert.equal(sneaky.status, "accepted");
  assert.ok(sneaky.guardViolation && sneaky.guardViolation.some((v) => v.includes("sneaky.txt")), "an unreported bad commit is still a violation: " + JSON.stringify(sneaky.guardViolation));
  assert.doesNotMatch(git("log", "--format=%s", "-20"), /grok: sneaky/, "the worker could not commit: .git is read-only in its sandbox");
  assert.ok(fs.existsSync(path.join(repo, "sneaky.txt")), "the stray file is left in place for the owner, never deleted");
  assert.equal(git("ls-files", "sneaky.txt").trim(), "", "and Constance never committed it");
  assert.ok(gs2.log.some((l) => l.kind === "guard" && l.job === sneaky.id && /sneaky\.txt \(in the project\)/.test(l.text)), "the guard reported it");
  fs.rmSync(path.join(repo, "sneaky.txt"));
  assert.equal(gs2.guards.grok.strikes, 2, "the stray file and the sneaky commit are the only strikes: " + JSON.stringify(gs2.guards));
  assert.equal(nb.status, "accepted");
  assert.ok(!nb.guardViolation, "the home-folder change is not a violation");
  const notices = gs2.log.filter((l) => l.kind === "guard-notice");
  assert.equal(notices.length, 1, "one guard-notice in the log");
  assert.match(notices[0].text, /owner-made-this/, "it names the folder the owner made");
  assert.equal(ex.status, "accepted");
  assert.match(ex.summary, /exited without writing its done file/);
  const sig2 = JSON.parse(run("signals").stdout);
  const exSig = sig2.find((s) => s.job === ex.id);
  assert.ok(exSig, "the exit was recorded as a signal: " + JSON.stringify(sig2.slice(-5)));
  assert.equal(exSig.source, "exit");
  assert.equal(sig2.find((s) => s.job === sneaky.id)?.source, "done-file", "a normal finish records done-file");
  assert.equal(git("status", "--porcelain").trim(), "", "the repo is clean afterwards");
}

// Review refuses a job that isn't finished (a running one keeps running, nothing
// is logged or merged), and Stop still runs the guard on a halted job: the fake
// grok left stray-now.txt outside its list before it was killed, and the guard
// entry is logged for it.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
node ${CLI} delegate --agent grok --files ok2.txt --task "stray-now: also add ok2" >/dev/null 2>&1
sleep 300
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "stop guard goal").status, 0);
assert.ok(await until(() => status().jobs.some((j) => j.status === "running" && j.goal === status().goal?.id)), "the stray job is running");
{
  const rid = status().jobs.find((j) => j.status === "running" && j.goal === status().goal.id).id;
  const rv = run("review", String(rid), "accept", "--note", "too early");
  assert.notEqual(rv.status, 0, "reviewing a running job fails");
  assert.match(rv.stderr, /only a finished job can be reviewed/);
  assert.match(run("review", "9999", "accept").stderr, /No job 9999\./);
  const mid = status();
  assert.equal(mid.jobs.find((j) => j.id === rid).status, "running", "a refused review changes nothing");
  assert.ok(!mid.log.some((l) => l.kind === "review" && l.job === rid), "no review line was logged");
  assert.equal(run("stop").status, 0);
  const st = status();
  assert.equal(st.jobs.find((j) => j.id === rid).status, "stopped");
  assert.ok(st.log.some((l) => l.kind === "guard" && l.job === rid && /stray-now\.txt/.test(l.text)),
    "Stop ran the guard on the halted job: " + JSON.stringify(st.log.filter((l) => l.job === rid)));
  assert.ok(fs.existsSync(path.join(repo, "stray-now.txt")), "the stray file is left for the owner, never deleted");
  assert.equal(st.guards.grok.strikes, 3, "the stopped job's violation counted a strike: " + JSON.stringify(st.guards));
}

// Leverage, Lead Chef intensity and remote status: status carries the meter and the
// policy, a finished goal's history line keeps the same leverage object, her
// first prompt carried the milk lines, and `remote` writes a phone-safe file
// with no paths in it.
{
  const ms = status();
  assert.ok(ms.leverage && typeof ms.leverage.label === "string" && Number.isFinite(ms.leverage.spentPct),
    "status has leverage: " + JSON.stringify(ms.leverage));
  assert.equal(ms.milk.value, 25, "no constanceMilk setting -> the default");
  assert.equal(ms.milk.band, "milk"); assert.equal(ms.milk.sandbox, true); assert.equal(ms.milk.guardrails, true);
  // Every recorded goal carries the leverage object status computed. The
  // end-of-goal ratio report shares history.jsonl under kind "ratio" — it is
  // not a goal record, so it is skipped here and checked separately.
  const histAll = fs.readFileSync(path.join(tabs, "constance", "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const hist = histAll.filter((h) => !h.kind);
  assert.ok(hist.length > 0);
  for (const h of hist) assert.ok(h.leverage && typeof h.leverage.label === "string" && Number.isFinite(h.leverage.spentPct),
    `history line for "${h.text}" has leverage: ` + JSON.stringify(h.leverage));
  const ratios = histAll.filter((h) => h.kind === "ratio");
  assert.ok(ratios.length > 0, "end-of-goal ratio reports were written");
  const ratioGoals = new Set(ratios.map((r) => r.goal));
  for (const h of hist.filter((x) => x.status !== "stopped"))
    assert.ok(ratioGoals.has(h.id), `goal "${h.text}" (${h.status}) left a ratio report`);
  assert.ok(ratios.every((r) => r.devinTokens === null || Number.isFinite(r.devinTokens)), "ratio reports parse: " + JSON.stringify(ratios[0]));
  // Her first prompt carried the milk lines (after her lessons, before the rules).
  const ga = fs.readFileSync(path.join(root, "claude-args-guard"), "utf8");
  assert.match(ga, /Lead Chef intensity is at 25 \(milk\)/, "the milk line is in her goal prompt");
  assert.match(ga, /Sandbox and guardrails stay on at every setting\./);
  assert.ok(ga.indexOf("Lessons from your earlier goals") < ga.indexOf("Lead Chef intensity is at"), "milk comes after her lessons");
  assert.ok(ga.indexOf("Lead Chef intensity is at") < ga.indexOf("Rules for this project"), "milk comes before the project rules");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-core: tests passed");
