// Goal-side scenarios split out of constance.test.mjs (part 2 of 3): the finish
// watcher, the goal queue, the second-try/backlog/spare rules, nudges, the
// sandbox-tmp done file, self-merge (sync and async), the sandbox-tmp sweep and
// the wiring checks. Self-contained: makeWorld builds its own scratch world.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, state, bin, repo, tabs, fakeHome, worktrees, proc, env, run, status, until, writeData, git, soon, setLoad, setMem } = makeWorld("constance-goals-");

// A NODE_OPTIONS preload pins the model catalog's free windows: every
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
env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--require ${catalogPin}`].filter(Boolean).join(" ");

// First-run gate prep: the settings.json makeWorld just wrote must mark the
// first-run card done, or the first real delegate is refused. Later rewrites
// that read, change and write it back keep the key on their own.
{
  const settingsFile = path.join(tabs, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  settings.constanceFirstRunDone = true;
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}

// Self-merge needs a real test command for the project: .constance/rules.md
// names one up front (the self-merge blocks below rely on it; in
// constance.test.mjs an earlier block created the file and appended the line).
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
fs.writeFileSync(path.join(repo, ".constance", "rules.md"), "test: test -f a.txt\n");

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
  $C check 1 --note "q1 is in"
elif grep -q "ask owner" <<<"$p"; then
  $C needs-owner "Pick a color for the button before I go on."
fi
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
# A goal's first planning step (not a nudge) records the goal its handoff names.
[[ "$p" != *"goal is not finished"* ]] && grep -m1 '^# Handoff: ' <<<"$p" >> "${root}/retry-goals.txt"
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
  $C check 1 --note "split worked" >> "${root}/retry.out" 2>&1
  $C backlog add --kind test --text "cover the parser edge cases" >> "${root}/retry.out" 2>&1
  $C backlog add --kind review --text "look over the guard design" >> "${root}/retry.out" 2>&1
  $C backlog add --kind nonsense --text "x" >> "${root}/retry.out" 2>&1 || echo "refused-kind" >> "${root}/retry.out"
  $C backlog >> "${root}/retry.out" 2>&1
  $C spare >> "${root}/retry.out" 2>&1
elif grep -q "Use it or lose it" <<<"$p"; then
  $C backlog done 1 >> "${root}/retry.out" 2>&1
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
  // Once per reset window: spare.json records each used window once (devin's
  // Daily window here) however many handoff lines the fake claude wrote, and
  // the morning report — rewritten when the spare goal ended — lists it once.
  const spareUsed = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "spare.json"), "utf8")).used;
  assert.deepEqual(spareUsed.map((k) => k.split(":").slice(0, 2).join(":")), ["devin:Daily"], "only one spare window was used");
  const spareReport = fs.readFileSync(path.join(tabs, "constance", "morning-report.md"), "utf8");
  assert.equal(spareReport.split("\n").filter((l) => /^- Use it or lose it/.test(l)).length, 1, "the morning report lists the spare goal once");
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));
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

// Self-merge: a copy that stays inside its files, passes the guard and passes
// the project's test command merges itself the moment it finishes — before any review.
// `reviews` lists it for her background review; send-back reverts the merge,
// accept only confirms it.
// Auto-land is on by default and would refuse every copy here — the fake repo's
// diff reaches no tests, so landDecision answers "no affected tests ran" and
// nothing merges. These blocks were written for the whole-suite selfMerge()
// path, so auto-land is off for them (as in constance-walls.test.mjs) and back
// on after the last self-merge block below.
{
  const settingsFile = path.join(tabs, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  settings.constanceAutoLand = false;
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}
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

// Auto-land back on for whatever follows the self-merge e2e blocks.
{
  const settingsFile = path.join(tabs, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  delete settings.constanceAutoLand;
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}

// Every finished or stopped job removed its own sandbox /tmp.
{
  const jobsNow = JSON.parse(fs.readFileSync(path.join(tabs, "constance", "jobs.json"), "utf8")).jobs;
  for (const j of jobsNow) if (j.tmp && ["finished", "accepted", "sent back", "stopped"].includes(j.status)) assert.ok(!fs.existsSync(j.tmp), `job ${j.id}'s temp folder is gone`);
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
sleep 40
$C wait --timeout 30 > "${root}/wire-wait.json"
id=$(grep -o '"id": [0-9]*' "${root}/wire-wait.json" | head -1 | grep -o '[0-9]*')
$C review "$id" accept --note "ok" >> "${root}/wire.out" 2>&1
$C route plan >> "${root}/wire.out" 2>&1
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

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-goals: tests passed");
