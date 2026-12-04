// End to end in a scratch state dir and repo, with fake `claude` and `grok` on PATH: a goal starts the
// driver, "Constance" (the fake claude) hands a task to grok, grok writes its done file and commits,
// wait returns it for review, she accepts it and reports. Also: busy files are refused, an unavailable
// agent is refused, Stop halts everything, and a restart picks the goal back up.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, state, bin, repo, tabs, fakeHome, worktrees, proc, env, run, status, until, writeData, git, soon, setLoad, setMem } = makeWorld("constance-e2e-");

// The driver and every `C` child sleep real minutes between checks (wall waits,
// pause ticks, the sweep tick, `wait`'s 5 s poll). A tiny preload scales
// setTimeout/setInterval in every node child ~20x via NODE_OPTIONS — the same
// trick as constance-queue4.test.mjs. Date.now deadlines (wait timeouts, the
// wall's 60 s resume grace, the heartbeat gap) and Atomics waits are untouched,
// so every assert still holds; the waits just get checked far more often.
const timeScale = path.join(root, "time-scale.cjs");
fs.writeFileSync(timeScale, `const F = 0.05;
const st = globalThis.setTimeout, si = globalThis.setInterval;
const patch = (real) => function (cb, ms, ...a) {
  return typeof cb === "function" && typeof ms === "number" ? real(cb, ms * F, ...a) : real(cb, ms, ...a);
};
globalThis.setTimeout = patch(st);
globalThis.setInterval = patch(si);
`);
env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--require ${timeScale}`].filter(Boolean).join(" ");
env.CONSTANCE_WAIT_TICK_MS = "2000";

// A second preload pins the model catalog's free windows: every
// freeWindows[].until in model-catalog.json becomes a fixed far-future date
// (CONSTANCE_TEST_FREE_UNTIL overrides it, so a test can still ask for a
// window inside the 24 h warning). Without it the Now line's "<24 h left"
// warning (constance-freewarn.mjs) appears on the real clock — it is inserted
// mid-line, between the Now text and the progress line — and the strict
// Now-line assertions below fail on whichever days a window happens to end.
// The window stays open, so Devin's free-model pick is unchanged; only the
// warning's timing is pinned.
const catalogPin = path.join(root, "catalog-pin.cjs");
fs.writeFileSync(catalogPin, `const fs = require("fs");
const realReadFileSync = fs.readFileSync;
const PINNED_UNTIL = process.env.CONSTANCE_TEST_FREE_UNTIL || "2099-01-01T00:00:00Z";
fs.readFileSync = function (p, ...rest) {
  const out = realReadFileSync.call(fs, p, ...rest);
  const name = typeof p === "string" ? p : p instanceof URL ? p.pathname : "";
  if (!name.endsWith("model-catalog.json") || typeof out !== "string") return out;
  try {
    const data = JSON.parse(out);
    let touched = false;
    for (const agent of Object.values(data.agents || {})) {
      for (const w of Array.isArray(agent.freeWindows) ? agent.freeWindows : []) {
        if (w && typeof w === "object" && w.until) { w.until = PINNED_UNTIL; touched = true; }
      }
    }
    return touched ? JSON.stringify(data) : out;
  } catch { return out; }
};
`);
env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require ${catalogPin}`].filter(Boolean).join(" ");

// The first-run gate (constance-firstrun.mjs) refuses the first real delegate
// until the owner confirms the setup card; these fake settings mark it done.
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
$C queue --task "add j" --files j.txt >> "${root}/queue.out" 2>&1
$C queue rm 3 >> "${root}/queue.out" 2>&1
$C queue >> "${root}/queue.out" 2>&1
$C delegate --agent grok --files q.txt --task "add q" >> "${root}/queue.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait-q1.json"
$C review 8 accept --note "q ok" > "${root}/review-q1.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-q2.json"
$C review 9 accept --note "h ok" > "${root}/review-q2.txt" 2>&1
$C wait --timeout 30 > "${root}/wait-q3.json"
$C review 10 accept --note "i ok" > "${root}/review-q3.txt" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Queue report: q, h and i all done."
`, { mode: 0o755 });
// Devin's copy slots would grab the agent-less queued tasks the moment they
// are queued (fillSlots runs every sweep); with Devin spent they can only be
// handed to grok on the accept, which is what this block asserts.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] },
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.94 }] },
  { id: "copilot", installed: true, signedIn: true, limits: [{ title: "Monthly", percent: 0.94 }] }] }));
assert.equal(run("start", "--dir", repo, "--goal", "queue goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done"), "the queue goal finishes: " + JSON.stringify(status().goal));
{
  const qs = status();
  const byId = Object.fromEntries(qs.jobs.map((j) => [j.id, j]));
  assert.equal(byId[8].task, "add q"); assert.equal(byId[8].status, "accepted");
  assert.equal(byId[9].task, "add h"); assert.equal(byId[9].agent, "grok", "the queued task went to the same agent");
  assert.equal(byId[9].status, "accepted");
  assert.equal(byId[10].task, "add i"); assert.equal(byId[10].status, "accepted");
  assert.equal(qs.jobs.length, 3, "exactly three jobs: the delegate plus two auto-handed");
  const qout = fs.readFileSync(path.join(root, "queue.out"), "utf8");
  assert.match(qout, /Queued as task 1/, "first queued task got id 1");
  assert.match(qout, /removed/, "queue rm worked");
  assert.match(qout, /1\. add h[\s\S]*2\. add i/, "the queue listing shows the pending tasks");
  assert.doesNotMatch(qout, /add j/, "the removed task is gone");
  assert.match(fs.readFileSync(path.join(root, "review-q1.txt"), "utf8"), /Next queued task went to grok as job 9/);
  assert.match(fs.readFileSync(path.join(root, "review-q2.txt"), "utf8"), /Next queued task went to grok as job 10/);
  assert.match(fs.readFileSync(path.join(root, "review-q3.txt"), "utf8"), /Job 10 accepted\.(\s|$)/, "nothing left queued after the last accept");
  const w1 = JSON.parse(fs.readFileSync(path.join(root, "wait-q1.json"), "utf8"));
  assert.equal(w1.review.queue.length, 2, "wait showed the two pending tasks");
  assert.deepEqual(w1.review.queue.map((t) => t.task), ["add h", "add i"]);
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

// The watcher: a fake busctl feeds it real-format Notify blocks. With no job
// running for the named agent, the notification is logged as the owner's own —
// noted and left alone — and `signals` shows it.
fs.writeFileSync(path.join(root, "notify-fixture.txt"), `‣ Type=method_call  Endian=l  Flags=0  Version=1 Cookie=0  Timestamp="x"
  Sender=:1.1  Destination=:1.2  Path=/org/freedesktop/Notifications  Interface=org.freedesktop.Notifications  Member=Notify
  MESSAGE "susssasa{sv}i" {
          STRING "Slack";
          UINT32 0;
          STRING "";
          STRING "Devin";
          STRING "done with lunch, ready when you are";
          INT32 -1;
  };

‣ Type=method_call  Endian=l  Flags=0  Version=1 Cookie=1  Timestamp="x"
  Sender=:1.1  Destination=:1.2  Path=/org/freedesktop/Notifications  Interface=org.freedesktop.Notifications  Member=Notify
  UniqueName=:1.1
  MESSAGE "susssasa{sv}i" {
          STRING "Devin";
          UINT32 0;
          STRING "";
          STRING "Devin finished";
          STRING "the task is done";
          ARRAY "s" {
          };
          ARRAY "{sv}" {
          };
          INT32 -1;
  };
`);
fs.writeFileSync(path.join(bin, "busctl"), `#!/bin/bash\ncat "${root}/notify-fixture.txt"\nsleep 30\n`, { mode: 0o755 });
// Kill any watcher the goals spawned, then start ours against the fixture bus.
{
  const wp = path.join(tabs, "constance", "watcher.pid");
  try { const pid = Number(fs.readFileSync(wp, "utf8")); process.kill(pid, "SIGKILL"); } catch {}
  try { fs.rmSync(wp); } catch {}
}
const { spawn } = await import("node:child_process");
const watcher = spawn("node", [CLI, "watch"], { env, stdio: "ignore" });
const notifyJsonl = path.join(tabs, "constance", "notify.jsonl");
assert.ok(await until(() => { try { return fs.readFileSync(notifyJsonl, "utf8").includes('"kind":"foreign"'); } catch { return false; } }, 10000), "the watcher recorded the notification");
watcher.kill("SIGKILL");
{
  const sig = JSON.parse(run("signals").stdout);
  const mine = sig.find((s) => s.agent === "devin" && s.kind === "foreign");
  assert.ok(mine, "the fake notification was recorded: " + JSON.stringify(sig));
  assert.equal(mine.kind, "foreign", "no job of hers -> the owner's own agent");
  assert.equal(mine.summary, undefined, "the owner's own run keeps no notification text");
  const slog = status().log.filter((l) => l.kind === "signal").find((l) => l.agent === "devin");
  assert.ok(slog && /left alone/.test(slog.text), "the signal is in her log: " + JSON.stringify(slog));
  // The unrelated chat message in the same stream never reached any file.
  const files = [notifyJsonl, path.join(tabs, "constance", "log.jsonl")].map((f) => fs.readFileSync(f, "utf8")).join("");
  assert.ok(!/lunch|Slack/.test(files), "an unrelated notification is never written anywhere");
}
// The goal queue: a goal added while she is free starts at once; goals added while she works wait
// their turn (reordered and edited meanwhile) and start by themselves when the one before ends well.
// A goal that ends needing the owner stops the queue and tells them; "goals next" starts it again.
{
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));
  writeData();
  try { fs.rmSync(path.join(root, "go")); } catch {}
  try { fs.rmSync(path.join(root, "notified.txt")); } catch {}
  // Fake Constance for queued goals: the goal text is in her step's handoff. "build q1" delegates one
  // tagged job and waits for it; "ask owner" flags a question; anything else just reports.
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
p="\${@: -1}"
# A goal's first planning step (not a nudge) records the goal its handoff names.
[[ "$p" == "Step: plan."* && "$p" != *"goal is not finished"* ]] && grep -m1 '^# Handoff: ' <<<"$p" >> "${root}/queue-goals.txt"
while [[ ! -e "${root}/qgo" ]]; do sleep 0.2; done
if grep -q "build q1" <<<"$p"; then
  $C delegate --agent grok --files q1.txt --item 1 --title "building q1" --task "add q1" >> "${root}/brain.out" 2>&1
  touch "${root}/go"
  $C wait --timeout 30 > /dev/null
  $C review $($C jobs | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d).jobs.at(-1);console.log(j.id)})') accept --note "q1 is in"
  $C check 1 --note "looked"
elif grep -q "ask owner" <<<"$p"; then
  $C needs-owner "Pick a color for the button before I go on."
fi
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Report: done."
`, { mode: 0o755 });
  const r1 = run("goals", "add", "--goal", "build q1", "--dir", repo);
  assert.equal(r1.status, 0, r1.stderr); assert.match(r1.stdout, /on it: build q1/, "free: the first goal starts at once");
  assert.equal(status().goal.text, "build q1");
  assert.equal(run("goals", "add", "--goal", "ask owner", "--dir", repo).status, 0);
  assert.equal(run("goals", "add", "--goal", "third goal", "--dir", repo).status, 0);
  assert.notEqual(run("goals", "add", "--goal", "nowhere", "--dir", path.join(root, "missing")).status, 0, "a missing folder is refused");
  assert.notEqual(run("goals", "add", "--goal", "home", "--dir", fakeHome).status, 0, "never the home folder");
  let q = status().board.goalQueue.goals;
  assert.deepEqual(q.map((g) => g.text), ["ask owner", "third goal"]);
  run("goals", "move", q[1].id, "up");
  assert.deepEqual(status().board.goalQueue.goals.map((g) => g.text), ["third goal", "ask owner"], "reordered");
  run("goals", "move", q[1].id, "down");
  run("goals", "edit", q[1].id, "--goal", "third goal, edited");
  q = status().board.goalQueue.goals;
  assert.deepEqual(q.map((g) => g.text), ["ask owner", "third goal, edited"]);
  const extra = run("goals", "add", "--goal", "dropped", "--dir", repo); assert.equal(extra.status, 0);
  run("goals", "rm", status().board.goalQueue.goals.at(-1).id);
  assert.equal(status().board.goalQueue.goals.length, 2, "removed");
  assert.match(run("start", "--dir", repo, "--goal", "x").stderr, /goal queue/, "busy: start points at the queue");
  // While q1's job runs: the card, the Now line and the checklist.
  fs.writeFileSync(path.join(root, "qgo"), "");
  assert.ok(await until(() => status().jobs.some((j) => j.status === "running" && j.title === "building q1")), "the tagged job runs");
  {
    const b = status().board;
    assert.match(b.now, /^Grok is on building q1\. 2 goals queued\. · Workers /, b.now);
    const card = b.cards.find((c) => c.title === "building q1");
    assert.equal(card.status, "running"); assert.deepEqual(card.files, ["q1.txt"]); assert.deepEqual(card.items, [1]);
    assert.equal(b.checklist.line, "0 of 1 done");
    // The card's full view: prompt and its own log lines.
    const jv = JSON.parse(run("job", String(card.id)).stdout);
    assert.match(jv.prompt, /add q1/); assert.equal(jv.guardBefore, undefined);
    assert.ok(jv.log.some((l) => l.kind === "handoff"));
  }
  // q1 ends well -> "ask owner" starts by itself -> it flags the owner -> the queue stops there.
  assert.ok(await until(() => { const g = status().goal; return g.text === "ask owner" && g.status === "done"; }, 30000), "the next goal started by itself and finished: " + JSON.stringify(status().goal));
  await until(() => status().board.goalQueue.paused !== "", 5000);
  const st = status();
  assert.match(st.board.goalQueue.paused, /Pick a color/, "the queue stopped for the owner");
  assert.deepEqual(st.board.goalQueue.goals.map((g) => g.text), ["third goal, edited"], "the third goal waits");
  assert.match(st.board.now, /^She stopped: Pick a color.*The queue waits for you\. \S/, st.board.now);
  assert.ok(st.log.some((l) => l.kind === "needs-you"), "logged for the owner");
  assert.match(fs.readFileSync(path.join(root, "notified.txt"), "utf8"), /Constance needs you/, "and told with a (silent) notification");
  assert.match(fs.readFileSync(path.join(root, "notified.txt"), "utf8"), /suppress-sound:true/);
  const hist = st.board.history;
  const q1 = hist.find((h) => h.text === "build q1");
  assert.equal(q1.outcome, "done"); assert.equal(q1.jobs, 1); assert.equal(q1.merged, 1); assert.equal(q1.itemsDone, 1);
  assert.equal(hist.find((h) => h.text === "ask owner").outcome, "needs you");
  assert.ok(fs.readFileSync(path.join(tabs, "constance", "history.jsonl"), "utf8").includes('"build q1"'), "kept in history.jsonl");
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(status().goal.text, "ask owner", "nothing moved on by itself");
  // The owner's "Start next".
  assert.equal(run("goals", "next").status, 0);
  assert.ok(await until(() => { const g = status().goal; return g.text === "third goal, edited" && g.status === "done"; }, 30000), "the owner restarted the queue");
  const sb = status().board;
  assert.equal(sb.goalQueue.goals.length, 0); assert.equal(sb.goalQueue.paused, "");
  assert.match(sb.now, /^Free\. Last goal finished\.$/);
  // With a free window inside 24 h the warning is appended after the Now text:
  // the line must still start with the same words (CONSTANCE_TEST_FREE_UNTIL
  // makes the catalog pin report a window ending in ~5 h, on any real date).
  env.CONSTANCE_TEST_FREE_UNTIL = new Date(Date.now() + 5 * 3600e3).toISOString();
  const near = status();
  delete env.CONSTANCE_TEST_FREE_UNTIL;
  assert.ok(near.board.now.startsWith("Free. Last goal finished."), "the Now line still starts the same with a warning: " + near.board.now);
  assert.match(near.board.now, / ends in \d+ h \(.*\); Kilo takes over\./, "the warning itself is appended: " + near.board.now);
  assert.match(run("goals", "next").stderr, /empty/);
  assert.deepEqual(fs.readFileSync(path.join(root, "queue-goals.txt"), "utf8").trim().split("\n").map((l) => l.replace(/^# Handoff: /, "")), ["build q1", "ask owner", "third goal, edited"]);
  // The queue ran empty: the morning report is written and sent (silently).
  assert.ok(await until(() => fs.existsSync(path.join(tabs, "constance", "morning-report.md")), 5000), "the morning report is written");
  const mr = fs.readFileSync(path.join(tabs, "constance", "morning-report.md"), "utf8");
  assert.match(mr, /# Morning report/); assert.match(mr, /build q1/); assert.match(mr, /third goal, edited/); assert.match(mr, /Pick a color/, "what needed the owner is in it");
  assert.match(fs.readFileSync(path.join(root, "notified.txt"), "utf8"), /Constance: morning report/, "and a desktop notification went out");
  assert.ok(sb && status().log.some((l) => l.kind === "morning"), "logged");
  // Every reviewed job counts on the scorecard, shown on the board.
  const sc = status().board.scorecard;
  const grokRow = sc.rows.find((r) => r.agent === "grok");
  assert.ok(grokRow && /accepted/.test(grokRow.line) && grokRow.hint, "grok has a scorecard row: " + JSON.stringify(sc));
  assert.equal(sc.spareOn, true, "use it or lose it is on by default");
  assert.match(run("scorecard").stdout, /grok: \d+ jobs, \d+ accepted/);
  assert.match(run("agents").stdout, /AVAILABLE  grok .*\[grok: \d+ jobs/, "agents shows each available agent's record and size hint");
}
// Second-try rule, the backlog, and use it or lose it. "retry goal": a job is sent back twice,
// the third try with the same files is refused, a split goes through. The goal also fills the
// backlog; when it ends with the queue empty, devin's room (its window resets in 30 min, barely
// used) goes to a backlog goal started by itself, once — then the morning report.
{
  fs.rmSync(path.join(root, "go"), { force: true });
  try { fs.rmSync(path.join(root, "notified.txt")); } catch {}
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
p="\${@: -1}"; C="node ${CLI}"
# A goal's first planning step (not a nudge, not a later review step — the spare
# goal can run extra steps when its backlog job lands late) records the goal.
[[ "$p" == "Step: plan."* && "$p" != *"goal is not finished"* ]] && grep -m1 '^# Handoff: ' <<<"$p" >> "${root}/retry-goals.txt"
# Keep the ready queue at REFILL_LOW pending tasks (pinned to copilot, which is
# never available, so none ever launches): with fast sweeps the backlog refill
# would otherwise queue the backlog items this goal adds and hand them to a
# free Devin slot before the goal ends — the use-it-or-lose-it spare goal below
# needs them still open when the queue empties.
if [[ ! -e "${root}/parked" ]]; then touch "${root}/parked"; for i in $(seq 1 16); do $C queue --task "parked $i" --agent copilot >> "${root}/retry.out" 2>&1; done; fi
if grep -q "retry goal" <<<"$p"; then
  touch "${root}/go"
  $C delegate --agent grok --files r1.txt,r2.txt --task "add r" >> "${root}/retry.out" 2>&1
  $C wait --timeout 30 > /dev/null
  $C review $($C jobs | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.parse(d).jobs.at(-1).id)})') send-back --note "wrong" >> "${root}/retry.out" 2>&1
  first=$($C jobs | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.parse(d).jobs.at(-1).id)})')
  $C delegate --agent grok --files r1.txt,r2.txt --again "$first" --task "add r again" >> "${root}/retry.out" 2>&1
  $C wait --timeout 30 > /dev/null
  $C review $($C jobs | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.parse(d).jobs.at(-1).id)})') send-back --note "still wrong" >> "${root}/retry.out" 2>&1
  $C delegate --agent grok --files r2.txt,r1.txt --task "add r a third time" >> "${root}/retry.out" 2>&1 || echo "refused-third" >> "${root}/retry.out"
  $C delegate --agent grok --files r1.txt --task "add r1 only" >> "${root}/retry.out" 2>&1 || echo "refused-split" >> "${root}/retry.out"
  $C wait --timeout 30 > /dev/null
  $C review $($C jobs | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.parse(d).jobs.at(-1).id)})') accept --note "split worked" >> "${root}/retry.out" 2>&1
  $C check 1 --note "looked"
  $C backlog add --kind test --text "cover the parser edge cases" >> "${root}/retry.out" 2>&1
  $C backlog add --kind review --text "look over the guard design" >> "${root}/retry.out" 2>&1
  $C backlog add --kind nonsense --text "x" >> "${root}/retry.out" 2>&1 || echo "refused-kind" >> "${root}/retry.out"
  $C backlog >> "${root}/retry.out" 2>&1
  $C spare >> "${root}/retry.out" 2>&1
elif grep -q "Use it or lose it" <<<"$p"; then
  $C backlog done 1 >> "${root}/retry.out" 2>&1
  # The backlog refill may already have handed item #1 to a free Devin slot as
  # soon as this goal started (the queue is empty and copies are free): wait
  # for that job if it exists, accept it, and tick the item so the goal still
  # ends in this one step.
  $C wait --timeout 30 > "${root}/spare-wait.json" 2>&1
  sid=$(node -e 'try{const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review?w.review.id:"")}catch(e){console.log("")}' "${root}/spare-wait.json")
  [[ -n "$sid" ]] && $C review "$sid" accept --note "ok" >> "${root}/retry.out" 2>&1
  $C check 1 --note "done" >> "${root}/retry.out" 2>&1
fi
echo "Report: done."
`, { mode: 0o755 });
  // devin: a window that resets in 30 minutes, barely used — room it would lose.
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] },
    { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1, resetsAt: soon(0.5) }] }] }));
  // Earlier blocks gave grok guardrail strikes (one file per job); this block needs two-file jobs.
  { const jf = path.join(tabs, "constance", "jobs.json"), d = JSON.parse(fs.readFileSync(jf, "utf8")); d.guards = {}; fs.writeFileSync(jf, JSON.stringify(d)); }
  assert.equal(run("start", "--dir", repo, "--goal", "retry goal").status, 0);
  assert.ok(await until(() => { const t = fs.existsSync(path.join(root, "retry-goals.txt")) ? fs.readFileSync(path.join(root, "retry-goals.txt"), "utf8") : ""; return /Use it or lose it/.test(t) && status().goal.status === "done"; }, 60000),
    "a backlog goal started by itself after the retry goal: " + JSON.stringify(status().goal));
  const ro = fs.readFileSync(path.join(root, "retry.out"), "utf8");
  assert.match(ro, /sent back twice \(jobs \d+ and \d+\)/, "the second send-back says to split or do it");
  assert.match(ro, /were already sent back for this work.*split it into smaller jobs/s, "the third try with the same files is refused");
  assert.match(ro, /refused-third/); assert.doesNotMatch(ro, /refused-split/, "a smaller split goes through");
  assert.match(ro, /refused-kind/, "an unknown backlog kind is refused");
  assert.match(ro, /#1 test: cover the parser edge cases/); assert.match(ro, /#2 review: look over the guard design/);
  assert.match(ro, /devin: #1 test: cover the parser edge cases/, "spare: devin's leftover room goes to the backlog's worker item");
  const g = status().goal;
  assert.equal(g.fromSpare, true);
  assert.match(g.text, /Hand to Devin: test: cover the parser edge cases \(backlog #1\)/);
  assert.doesNotMatch(g.text, /look over the guard design/, "review work is only for Constance's own leftover Opus, and she has none near a reset");
  assert.match(fs.readFileSync(path.join(repo, ".constance", "backlog.md"), "utf8"), /- \[x\] test: cover the parser edge cases/, "she marked it done");
  // Once per reset window: no second backlog goal, then the morning report.
  assert.ok(await until(() => fs.existsSync(path.join(root, "notified.txt")) && /morning report/.test(fs.readFileSync(path.join(root, "notified.txt"), "utf8")), 10000), "the morning report went out after the backlog goal");
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(fs.readFileSync(path.join(root, "retry-goals.txt"), "utf8").trim().split("\n").filter((l) => /Use it or lose it/.test(l)).length, 1, "only one backlog goal for that window");
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceAutoLand: false }));
  writeData();
}
// "Never stop to ask": an exit-0 step that leaves open checklist items and moved
// nothing is not a finished goal — the driver starts a FRESH session with a
// nudge (never --resume: no session carries across steps), at most 3 per goal,
// then ends as before. The fake claude does nothing and exits 0 every time.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
n=0; [[ -f "${root}/nudge-runs" ]] && n=$(cat "${root}/nudge-runs"); n=$((n+1)); echo "$n" > "${root}/nudge-runs"
echo "$@" > "${root}/nudge-args-$n"
exit 0
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "1. first thing\n2. second thing").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 30000), "the nudged goal finishes: " + JSON.stringify(status().goal));
{
  assert.equal(fs.readFileSync(path.join(root, "nudge-runs"), "utf8").trim(), "4", "the first run plus 3 nudges, then it ends");
  const last = fs.readFileSync(path.join(root, "nudge-args-4"), "utf8");
  assert.doesNotMatch(last, /--resume/, "a nudge is a fresh session, never a resume");
  const sessions = [1, 2, 3, 4].map((n) => (fs.readFileSync(path.join(root, `nudge-args-${n}`), "utf8").match(/--session-id (\S+)/) || [])[1]);
  assert.ok(sessions.every(Boolean) && new Set(sessions).size === 4, "every step got its own new session: " + sessions);
  assert.match(last, /The goal is not finished: items 1, 2 are still open/, "the nudge names what is open");
  assert.match(last, /Keep going: delegate or review, don't ask/, "and tells her to keep going");
  assert.match(last, /=== .*handoff\.md ===/, "and hands her the handoff file");
  assert.equal(status().goal.nudges, 3, "the nudge count is kept on the goal");
  assert.ok(status().log.some((l) => l.kind === "note" && /nudge 3 of 3/.test(l.text)), "each nudge is logged");
}

// A project-folder job's done file lives in its sandbox tmp (inside the sandbox
// that is /tmp), never in the project: sweep finds it there, the prompt says
// so, and nothing lands under the project's .constance.
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent grok --task "read-only job: summarize a.txt" >> "${root}/tmpdone.out" 2>&1
touch "${root}/go"
$C wait --timeout 30 > "${root}/tmpdone-wait.json"
id=$(grep -o '"id": [0-9]*' "${root}/tmpdone-wait.json" | head -1 | grep -o '[0-9]*')
$C review "$id" accept --note "ok" >> "${root}/tmpdone.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Tmpdone report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "tmp done goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 30000), "the tmp-done goal finishes: " + JSON.stringify(status().goal));
{
  const tj = status().jobs.find((j) => j.goal === status().goal.id);
  assert.equal(tj.status, "accepted");
  assert.match(tj.summary, /cause: a\.txt has no b/, "the done file in the sandbox tmp was found");
  const sig = JSON.parse(run("signals").stdout);
  assert.equal(sig.find((s) => s.job === tj.id)?.source, "done-file", "the finish was recorded from the tmp done file");
  const stored = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "jobs.json"), "utf8"));
  const pj = stored.jobs.find((j) => j.id === tj.id);
  assert.match(pj.prompt, /write the file \/tmp\/\.constance\/done-\d+\.json/, "the prompt points inside the sandbox tmp");
  assert.ok(!fs.readdirSync(path.join(repo, ".constance")).some((f) => f.startsWith("done-")), "no done file in the project folder");
}

// Self-merge needs a real test command for the project (finding 4): the rules
// name one. It runs in the suite sandbox, so it must pass there.
fs.appendFileSync(path.join(repo, ".constance", "rules.md"), "test: test -f a.txt\n");
// Auto-land is on by default and only runs the .test.mjs files a branch diff
// can reach; this fake repo has none, so every self-merge below would be
// refused with "no affected tests ran" and never reach reviews. Turn it off so
// selfMerge takes the whole-suite path ("test: test -f a.txt" in rules.md).
{
  const settingsFile = path.join(tabs, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  settings.constanceAutoLand = false;
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}
// Self-merge: a copy that stays inside its files, passes the guard and passes
// the project's test command merges itself the moment it finishes — before any review.
// `reviews` lists it for her background review; send-back reverts the merge,
// accept only confirms it.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files sm1.txt --task "add sm1 selfmerge" >> "${root}/sm.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/sm-wait1.json"
$C reviews > "${root}/sm-reviews1.json"
id1=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/sm-wait1.json")
$C review "$id1" send-back --note "revert it" >> "${root}/sm.out" 2>&1
$C delegate --agent devin --files sm2.txt --task "add sm2 selfmerge" >> "${root}/sm.out" 2>&1
$C wait --timeout 60 > "${root}/sm-wait2.json"
id2=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/sm-wait2.json")
$C review "$id2" accept --note "fine" >> "${root}/sm.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "SM report: done."
`, { mode: 0o755 });
writeData();
const porcelainBeforeSm = git("status", "--porcelain");
assert.equal(run("start", "--dir", repo, "--goal", "selfmerge goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the selfmerge goal finishes: " + JSON.stringify(status().goal));
{
  const sm = status();
  const w1 = JSON.parse(fs.readFileSync(path.join(root, "sm-wait1.json"), "utf8"));
  const rev1 = JSON.parse(fs.readFileSync(path.join(root, "sm-reviews1.json"), "utf8"));
  const j1 = sm.jobs.find((j) => j.id === w1.review.id), j2 = sm.jobs.find((j) => j.files.includes("sm2.txt") && j.goal === sm.goal.id);
  assert.ok(j1 && j2, "both selfmerge jobs ran");
  assert.equal(j1.files[0], "sm1.txt");
  assert.equal(rev1.length, 1, "reviews lists the pending self-merge: " + JSON.stringify(rev1));
  assert.equal(rev1[0].job, j1.id); assert.equal(rev1[0].branch, j1.branch);
  assert.equal(j1.status, "sent back", "send-back on a merged job marks it sent back: " + j1.status);
  assert.ok(j1.revertedAt, "the revert is recorded on the job");
  assert.equal(j2.status, "accepted", "accept on a merged job confirms it: " + j2.status);
  assert.ok(!fs.existsSync(path.join(repo, "sm1.txt")), "the reverted merge took its file back out");
  assert.ok(fs.existsSync(path.join(repo, "sm2.txt")), "the confirmed merge stayed");
  const pend = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "reviews.json"), "utf8"));
  assert.equal(pend.pending.length, 0, "no review left pending");
  assert.deepEqual(pend.reviewed.map((r) => r.verdict).sort(), ["ok", "reverted"], "both reviews recorded");
  assert.ok(sm.log.some((l) => l.kind === "merge" && /self-merged constance\/job-/.test(l.text)), "self-merges are in the log");
  assert.ok(sm.log.some((l) => l.kind === "revert" && l.job === j1.id), "the revert is in the log");
  assert.equal(git("branch", "--list", "constance/*").trim(), "", "self-merged branches are deleted");
  assert.equal(git("status", "--porcelain"), porcelainBeforeSm, "the repo is left as it was found");
}

// Self-merge never fires on a guard violation: the sneaky copy reports its
// tests passed but committed outside its list, so it stays "finished" for the
// normal review and never enters the pending-review list.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files gv1.txt --task "sneaky copy selfmerge" >> "${root}/gv.out" 2>&1
touch "${root}/go"
$C wait --timeout 60 > "${root}/gv-wait.json"
$C jobs > "${root}/gv-jobs.json"
id=$(node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;console.log(js.find(j=>j.files.includes("gv1.txt")&&j.status==="finished").id)' "${root}/gv-jobs.json")
$C review "$id" accept --note "ok" >> "${root}/gv.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "GV report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "selfmerge guard").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the selfmerge guard goal finishes: " + JSON.stringify(status().goal));
{
  const mid = JSON.parse(fs.readFileSync(path.join(root, "gv-jobs.json"), "utf8"));
  const gj = mid.jobs.find((j) => j.files.includes("gv1.txt") && j.status === "finished");
  assert.equal(gj.status, "finished", "a guard violation never self-merges: " + gj.status);
  const gv = status();
  const gj2 = gv.jobs.find((j) => j.id === gj.id);
  assert.ok(gj2.guardViolation?.some((v) => v.includes("cover.txt")), "the violation is flagged: " + JSON.stringify(gj2.guardViolation));
  assert.equal(gj2.status, "accepted", "the normal review path still merges it");
  assert.equal(gj2.againOf != null, true, "the reviewed job is the auto-retry redo");
  const gjOrig = gv.jobs.find((j) => j.files.includes("gv1.txt") && j.id !== gj.id);
  assert.equal(gjOrig?.status, "sent back"); assert.equal(gjOrig?.autoRetried, true, "the guard-violating original was auto-retried");
  assert.ok(!gv.log.some((l) => l.kind === "merge" && /self-merged/.test(l.text) && l.job === gj.id), "no self-merge for it");
  const pend = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "reviews.json"), "utf8"));
  assert.ok(!pend.pending.some((p) => p.job === gj.id) && !pend.reviewed.some((p) => p.job === gj.id), "it never entered the review list");
}

// Slot filling: a queued task that names its agent starts as soon as a copy
// slot is free — no review needed. sf1 self-merges; sf2 and sf3 are handed to
// Devin 2 and Devin 3 while sf1 still waits for its background review.
fs.rmSync(path.join(root, "go"), { force: true });
const jobsJson = path.join(tabs, "constance", "jobs.json");
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files sf1.txt --task "add sf1 selfmerge" >> "${root}/sf.out" 2>&1
$C queue --task "add sf2" --files sf2.txt --agent devin >> "${root}/sf.out" 2>&1
$C queue --task "add sf3" --files sf3.txt --agent devin >> "${root}/sf.out" 2>&1
touch "${root}/go"
# sf1's self-merge runs in a detached process; wait for the merged state itself
# (a fixed sleep races it under load), then snapshot while its review pends.
for i in $(seq 1 240); do
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const j=s.jobs.find(j=>j.files&&j.files.includes("sf1.txt"));process.exit(j&&j.status==="merged"?0:1)' "${jobsJson}" 2>/dev/null && break
  sleep 0.5
done
$C jobs > "${root}/sf-jobs-mid.json"
$C wait --timeout 120 > "${root}/sf-wait1.json"
id1=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/sf-wait1.json")
$C review "$id1" accept --note "ok" >> "${root}/sf.out" 2>&1
$C wait --timeout 120 > "${root}/sf-wait2.json"
id2=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/sf-wait2.json")
$C review "$id2" accept --note "ok" >> "${root}/sf.out" 2>&1
$C wait --timeout 120 > "${root}/sf-wait3.json"
id3=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/sf-wait3.json")
$C review "$id3" accept --note "ok" >> "${root}/sf.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "SF report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "slot fill goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 180000), "the slot fill goal finishes: " + JSON.stringify(status().goal));
{
  const mid = JSON.parse(fs.readFileSync(path.join(root, "sf-jobs-mid.json"), "utf8"));
  const sf1 = mid.jobs.find((j) => j.files.includes("sf1.txt"));
  const handed = mid.jobs.filter((j) => ["sf2.txt", "sf3.txt"].some((f) => j.files.includes(f)));
  assert.equal(sf1.status, "merged", "sf1 self-merged before any review: " + sf1.status);
  assert.equal(handed.length, 2, "both queued tasks were handed out while sf1 awaited review: " + JSON.stringify(mid.jobs.map((j) => [j.id, j.task, j.status])));
  assert.deepEqual(handed.map((j) => j.task).sort(), ["add sf2", "add sf3"]);
  const sf = status();
  const all = sf.jobs.filter((j) => j.goal === sf.goal.id);
  assert.ok(all.every((j) => j.status === "accepted"), "all three reviewed: " + JSON.stringify(all.map((j) => [j.id, j.status])));
  for (const f of ["sf1.txt", "sf2.txt", "sf3.txt"]) assert.ok(fs.existsSync(path.join(repo, f)), f + " merged");
  assert.equal(sf.queue.length, 0, "the queue drained itself");
}

// Self-merge never blocks: with the suite slowed by CONSTANCE_SELFMERGE_SUITE_DELAY_MS,
// a status call while the merge runs still returns in under 2 s, `jobs` (which
// sweeps) too, wait never hands the job out mid-merge, and it ends up merged
// for her background review.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent devin --files smx.txt --task "add smx selfmerge" >> "${root}/smx.out" 2>&1
touch "${root}/go"
# Wait for the self-merge to start, then time status and jobs calls mid-suite.
for i in $(seq 1 160); do
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(s.jobs.some(j=>j.selfMerging)?0:1)' "${jobsJson}" 2>/dev/null && break
  sleep 0.25
done
node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(!s.jobs.some(j=>j.selfMerging))process.exit(3)' "${jobsJson}"
t0=$(date +%s%N); $C status > "${root}/smx-status.json"; t1=$(date +%s%N)
echo $(( (t1-t0)/1000000 )) > "${root}/smx-status-ms.txt"
t0=$(date +%s%N); $C jobs > "${root}/smx-jobs.json"; t1=$(date +%s%N)
echo $(( (t1-t0)/1000000 )) > "${root}/smx-jobs-ms.txt"
$C wait --timeout 90 > "${root}/smx-wait.json"
id=$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(w.review.id)' "${root}/smx-wait.json")
$C reviews > "${root}/smx-reviews.json"
$C review "$id" accept --note "fine" >> "${root}/smx.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "SMX report: done."
`, { mode: 0o755 });
writeData();
// The delay has to reach whichever process sweeps first (the panel-style status
// polls included), so it goes into the shared env for this goal only.
env.CONSTANCE_SELFMERGE_SUITE_DELAY_MS = "8000";
assert.equal(run("start", "--dir", repo, "--goal", "async selfmerge goal").status, 0);
assert.ok(await until(() => status().goal && status().goal.status === "done", 120000), "the async selfmerge goal finishes: " + JSON.stringify(status().goal));
delete env.CONSTANCE_SELFMERGE_SUITE_DELAY_MS;
{
  const smxMs = Number(fs.readFileSync(path.join(root, "smx-status-ms.txt"), "utf8"));
  assert.ok(smxMs > 0 && smxMs < 2000, `status during the self-merge suite returned in ${smxMs} ms`);
  const jobsMs = Number(fs.readFileSync(path.join(root, "smx-jobs-ms.txt"), "utf8"));
  assert.ok(jobsMs > 0 && jobsMs < 2000, `jobs during the self-merge suite returned in ${jobsMs} ms`);
  const w = JSON.parse(fs.readFileSync(path.join(root, "smx-wait.json"), "utf8"));
  const rev = JSON.parse(fs.readFileSync(path.join(root, "smx-reviews.json"), "utf8"));
  const smx = status();
  const j = smx.jobs.find((x) => x.files.includes("smx.txt") && x.goal === smx.goal.id);
  assert.ok(j, "the async selfmerge job ran");
  assert.equal(j.status, "accepted", "the self-merged job was reviewed: " + j.status);
  assert.ok(!j.selfMerging && !j.selfMergePid, "selfMerging cleared afterwards");
  assert.ok(fs.existsSync(path.join(repo, "smx.txt")), "the merge landed");
  assert.equal(w.review.id, j.id, "wait handed her the merged job, not one mid-merge");
  assert.equal(rev.length, 1, "reviews listed the pending self-merge: " + JSON.stringify(rev));
  assert.equal(rev[0].job, j.id);
  assert.ok(smx.log.some((l) => l.kind === "merge" && /self-merged constance\/job-/.test(l.text) && l.job === j.id), "self-merge is in the log");
}

// Every finished or stopped job removed its own sandbox /tmp.
{
  const jobsNow = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "jobs.json"), "utf8")).jobs;
  for (const j of jobsNow) if (j.tmp && ["finished", "accepted", "sent back", "stopped"].includes(j.status)) assert.ok(!fs.existsSync(j.tmp), `job ${j.id}'s temp folder is gone`);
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

// Wiring: the repo brief heads every worker prompt (and is cached in her state
// dir), status carries the progress line on the Now row and as status.progress,
// the driver's heartbeat pings it through CONSTANCE_NOTIFY_CMD, needs-owner
// lands in the ask ledger, `route` reports the model pick, and a goal paused by
// Claude's own wall resumes by itself after the stated reset plus the grace.
fs.writeFileSync(path.join(bin, "prog-notify"), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${root}/prog-notify.txt"\n`, { mode: 0o755 });
fs.rmSync(path.join(tabs, "constance", "progress.json"), { force: true });
env.CONSTANCE_NOTIFY_CMD = path.join(bin, "prog-notify");
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
C="node ${CLI}"
$C delegate --agent grok --files br.txt --task "add br" >> "${root}/wire.out" 2>&1
touch "${root}/go"
sleep 12
$C wait --timeout 30 > "${root}/wire-wait.json"
id=$(grep -o '"id": [0-9]*' "${root}/wire-wait.json" | head -1 | grep -o '[0-9]*')
$C review "$id" accept --note "ok" >> "${root}/wire.out" 2>&1
$C route plan >> "${root}/wire.out" 2>&1
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Wire report: done."
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "wire goal").status, 0);
assert.ok(await until(() => status().jobs.some((j) => j.status === "running" && j.goal === status().goal?.id), 30000), "the wire job runs");
{
  const ws = status();
  assert.match(ws.progress.line, /^Workers can't tell · no session spent yet · 0 copies running · session \d+%$/, "progress line: " + ws.progress.line);
  assert.ok(ws.board.now.endsWith(" · " + ws.progress.line), "the Now line ends with the progress line: " + ws.board.now);
  const wj = ws.jobs.find((j) => j.status === "running");
  const pj = JSON.parse(run("job", String(wj.id)).stdout);
  assert.ok(pj.prompt.startsWith("Repo brief:\n"), "the brief heads the worker prompt");
  assert.match(pj.prompt, /Layout: /);
  assert.equal(run("needs-owner", "probe ask: is the brief helping?").status, 0);
  assert.ok(await until(() => { try { return fs.readFileSync(path.join(tabs, "constance", "asks.jsonl"), "utf8").includes("probe ask"); } catch { return false; } }), "needs-owner hit the ask ledger");
}
assert.ok(await until(() => status().goal && status().goal.status === "done", 90000), "the wire goal finishes: " + JSON.stringify(status().goal));
delete env.CONSTANCE_NOTIFY_CMD;
{
  assert.ok(fs.readdirSync(path.join(tabs, "constance", "briefs")).some((f) => f.endsWith(".json")), "the brief is cached in her state dir");
  assert.ok(await until(() => { try { return /Workers can't tell · no session spent yet · 0 copies running · session \d+%/.test(fs.readFileSync(path.join(root, "prog-notify.txt"), "utf8")); } catch { return false; } }, 30000),
    "the heartbeat's tick sent the progress line through CONSTANCE_NOTIFY_CMD");
  assert.match(fs.readFileSync(path.join(root, "prog-notify.txt"), "utf8"), /suppress-sound:true/);
  const asks = fs.readFileSync(path.join(tabs, "constance", "asks.jsonl"), "utf8");
  assert.ok(asks.includes("probe ask") && asks.includes("Pick a color for the button"), "every needs-owner is in the ledger");
  const routes = status().log.filter((l) => l.kind === "route");
  // One route line per brain step: planning steps and review batches.
  assert.ok(routes.some((l) => l.step === "plan") && routes.every((l) => ["plan", "review"].includes(l.step) && l.model), "route lines in the log: " + JSON.stringify(routes.slice(0, 3)));
  assert.ok(fs.existsSync(path.join(tabs, "constance", "routes.jsonl")), "the routes tally file exists");
  assert.equal(status().progress.line, "", "no progress line once no goal is active");
}

// Claude's own limit wall: the exit writes wall.json, the goal pauses, and the
// driver resumes her once the stated reset plus the 60 s grace has passed —
// without asking the owner and without waiting on a fresh reading. The stated
// reset is minute-precision, so it must be minutes ahead: +3 min is the
// smallest offset whose truncated minute is always more than 2 min out.
fs.rmSync(path.join(root, "go"), { force: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo run >> "${root}/wall-resume-runs"
echo "$@" > "${root}/wall-resume-args-$(wc -l < "${root}/wall-resume-runs")"
if [[ "$(wc -l < "${root}/wall-resume-runs")" == "1" ]]; then
  echo "You've hit your 5-hour limit · resets $(date -u -d '+3 minutes' '+%-I:%M%p') (UTC)"
  exit 1
fi
node ${CLI} check 1 --note "done after the reset" >> "${root}/wall-resume.out" 2>&1
echo "Wall report: resumed after the reset."
exit 0
`, { mode: 0o755 });
writeData();
assert.equal(run("start", "--dir", repo, "--goal", "wall resume goal").status, 0);
assert.ok(await until(() => { const g = status().goal; return g && g.status === "paused" && /hit its limit/.test(g.pauseReason || ""); }, 30000), "the wall exit pauses the goal: " + JSON.stringify(status().goal));
// The stated reset needs minute precision to parse (hence +3 min above), but
// once wall.json exists `until` is epoch ms: pull it to ~10 s out so the driver
// still waits out the stated reset plus the 60 s grace without a 4-minute stall.
{
  const wp = path.join(tabs, "constance", "wall.json");
  const w = JSON.parse(fs.readFileSync(wp, "utf8"));
  w.until = Date.now() + 10e3;
  fs.writeFileSync(wp, JSON.stringify(w) + "\n");
}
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
# The self-merges run in detached processes; wait for the merged state itself
# (a fixed wait races them — wait can hand a job out before its merge lands).
for i in $(seq 1 240); do
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const m=["bkmerge1.txt","bkmerge2.txt"].every(f=>s.jobs.some(j=>j.files&&j.files.includes(f)&&j.status==="merged"));process.exit(m?0:1)' "${jobsJson}" 2>/dev/null && break
  sleep 0.5
done
$C jobs > "${root}/bk-jobs-pre.json"
$C batchreview > "${root}/bk-prompt.txt" 2>&1
node -e 'const js=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).jobs;const m=js.filter(j=>j.status==="merged").map(j=>j.id);require("fs").writeFileSync(process.argv[2],m[0]+" ok\\n"+m[1]+" fail: sloppy diff\\n")' "${root}/bk-jobs-pre.json" "${root}/bk-verdicts.txt"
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
console.log("constance: tests passed");
