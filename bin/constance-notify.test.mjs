// Constance's ears: the busctl monitor parser reads real Notify blocks, a
// finished notification is matched to a running job by agent + done file +
// folder, a missing done file gets the folder inspected, and an agent with no
// job of hers is logged as the owner's own — never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NotifyParser, notificationsIn, agentInText, matchJob, handleNotification, inspectJobDir, recentSignals, notifyFile, allowedSender, logSaysFinished, jobFinishSignal, recordSignal } from "./constance-notify.mjs";
import { doneFile } from "./constance-jobs.mjs";

// A busctl monitor chunk in the exact shape captured live (method_call Notify
// followed by an unrelated method_return, then a second Notify with no trailing
// block — the parser's end() must still emit it).
const chunk = `‣ Type=method_call  Endian=l  Flags=0  Version=1 Cookie=9  Timestamp="x"
  Sender=:1.5100  Destination=:1.5071  Path=/org/freedesktop/Notifications  Interface=org.freedesktop.Notifications  Member=Notify
  UniqueName=:1.5100
  MESSAGE "susssasa{sv}i" {
          STRING "Devin";
          UINT32 0;
          STRING "";
          STRING "Devin finished";
          STRING "task done";
          ARRAY "s" {
          };
          ARRAY "{sv}" {
                  DICT_ENTRY "sv" {
                          STRING "urgency";
                          VARIANT "y" {
                                  BYTE 1;
                          };
                  };
          };
          INT32 -1;
  };

‣ Type=method_return  Endian=l  Flags=1  Version=1 Cookie=96  ReplyCookie=9  Timestamp="x"
  Sender=:1.5071  Destination=:1.5100
  UniqueName=:1.5071
  MESSAGE "u" {
          UINT32 1;
  };

‣ Type=method_call  Endian=l  Flags=0  Version=1 Cookie=10  Timestamp="x"
  Sender=:1.5100  Destination=:1.5071  Path=/org/freedesktop/Notifications  Interface=org.freedesktop.Notifications  Member=Notify
  UniqueName=:1.5100
  MESSAGE "susssasa{sv}i" {
          STRING "Grok";
          UINT32 0;
          STRING "";
          STRING "Grok finished";
          STRING "";
          ARRAY "s" {
          };
          ARRAY "{sv}" {
          };
          INT32 -1;
  };
`;

const evs = notificationsIn(chunk);
assert.equal(evs.length, 2, "both Notify calls parse, the method_return is ignored");
assert.deepEqual(evs[0], { app: "Devin", summary: "Devin finished", body: "task done" });
assert.deepEqual(evs[1], { app: "Grok", summary: "Grok finished", body: "" });
// Feeding line-by-line gives the same result as one-shot.
const p = new NotifyParser();
const streamed = [];
for (const line of chunk.split("\n")) { const e = p.feed(line); if (e) streamed.push(e); }
const tail = p.end(); if (tail) streamed.push(tail);
assert.deepEqual(streamed, evs, "streaming and one-shot agree");

// Agent names in notification text.
assert.equal(agentInText("Devin finished").id, "devin");
assert.equal(agentInText("grok is done").id, "grok");
assert.equal(agentInText("cursor-agent exited").id, "cursor");
assert.equal(agentInText("build succeeded"), null, "no agent named, no match");
assert.equal(agentInText("strategy session"), null, "agy inside a word does not match");

// Scratch project + state for matching tests.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-notify-"));
const repo = path.join(root, "repo"), stateDir = path.join(root, "state");
fs.mkdirSync(repo); fs.mkdirSync(stateDir, { recursive: true });
// Point git's env inside the scratch root so it never reads the real home
// (~/.gitconfig, XDG config); local repo config still carries the identity.
const gitHome = path.join(root, "home"), gitXdg = path.join(root, "xdg-config");
fs.mkdirSync(gitHome, { recursive: true }); fs.mkdirSync(gitXdg, { recursive: true });
const gitEnv = { ...process.env, HOME: gitHome, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: gitXdg };
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", env: gitEnv });
git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");

const jobs = [
  { id: 1, agent: "grok", status: "running", dir: repo, startedAt: 1 },
  { id: 2, agent: "devin", status: "running", dir: repo, startedAt: 2 },
  { id: 3, agent: "copilot", status: "accepted", dir: repo, startedAt: 3 },
];
// Job 2's done file exists; job 1's does not.
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });
fs.writeFileSync(doneFile(repo, 2), '{"summary":"done","commit":""}');

// "Devin finished" -> job 2 (its done file exists).
let m = matchJob("Devin finished", jobs);
assert.equal(m.kind, "agent-done"); assert.equal(m.job, 2); assert.equal(m.agent, "devin");
// "Grok finished" -> job 1, no done file -> still matched, flagged for inspection.
m = matchJob("Grok finished", jobs);
assert.equal(m.kind, "agent-done"); assert.equal(m.job, 1);
// A non-finish signal on a running agent is only a signal.
m = matchJob("Grok is thinking", jobs);
assert.equal(m.kind, "agent-signal"); assert.equal(m.job, 1);
// An agent with no running job is foreign — the owner's own run.
m = matchJob("Devin finished", jobs.filter((j) => j.id !== 2));
assert.equal(m.kind, "foreign"); assert.equal(m.agent, "devin");
assert.equal(m.job, undefined);
// An accepted job does not count as running.
m = matchJob("Copilot finished", jobs);
assert.equal(m.kind, "foreign");
// Nothing agent-shaped -> null.
assert.equal(matchJob("your coffee is ready", jobs), null);

// handleNotification records the event and inspects the folder when the done
// file is missing.
const ev = handleNotification({ app: "Grok", summary: "Grok finished", body: "" }, { jobs, storeDir: stateDir });
assert.equal(ev.kind, "agent-done"); assert.equal(ev.job, 1);
assert.match(ev.inspection, /no done file yet/);
assert.match(ev.inspection, /git log: /, "the git log is inspected");
assert.ok(fs.existsSync(notifyFile(stateDir)), "notify.jsonl is written");
assert.equal(recentSignals(stateDir).length, 1);
assert.equal(recentSignals(stateDir)[0].agent, "grok");
assert.equal(recentSignals(stateDir)[0].body, undefined, "the body is never stored");

// Privacy: the watcher sees every desktop notification. Anything not from a
// terminal or an agent CLI is dropped unread, even when it names an agent and
// sounds finished — chat from a person called Devin, mail about Claude, a
// browser tab, this plugin's own alerts.
const unrelated = [
  { app: "Music", summary: "track changed", body: "" },
  { app: "Slack", summary: "Devin", body: "done with the contract, ready to sign" },
  { app: "Thunderbird", summary: "Your Claude receipt", body: "payment complete" },
  { app: "Google Chrome", summary: "Gmail", body: "Grok finished the report you asked for" },
  { app: "Cook Meter", summary: "Claude just reset", body: "Session is ready, go cook." },
  { app: "Signal", summary: "Cursor", body: "finished!" },
];
for (const n of unrelated) {
  assert.equal(allowedSender(n.app), false, n.app);
  assert.equal(handleNotification(n, { jobs, storeDir: stateDir }), null, `${n.app} is ignored`);
}
assert.equal(recentSignals(stateDir).length, 1, "nothing unrelated reached notify.jsonl");
assert.ok(!/contract|receipt|Gmail|reset|Signal/.test(fs.readFileSync(notifyFile(stateDir), "utf8")), "no unrelated text on disk");
// Terminal and agent-CLI senders are heard.
assert.ok(allowedSender("Ghostty") && allowedSender("com.mitchellh.ghostty") && allowedSender("Claude Code") && allowedSender("codex"));
// The owner's own run (no job of hers) keeps no text at all, and only "finished" news counts.
const own = handleNotification({ app: "Ghostty", summary: "Codex finished", body: "secret project details" }, { jobs, storeDir: stateDir });
assert.deepEqual(Object.keys(own).sort(), ["agent", "at", "kind"]);
assert.equal(own.agent, "codex"); assert.equal(own.kind, "foreign");
assert.equal(handleNotification({ app: "Ghostty", summary: "Codex", body: "waiting for input" }, { jobs, storeDir: stateDir }), null, "a non-finish foreign signal is dropped");
assert.ok(!/secret project/.test(fs.readFileSync(notifyFile(stateDir), "utf8")), "foreign notification text is never stored");

// Two copies of the same agent: the one whose worktree done file exists is the
// one the notification belongs to, even when both are running.
{
  const wt = path.join(root, "wt-copy");
  fs.mkdirSync(path.join(wt, ".constance"), { recursive: true });
  fs.writeFileSync(doneFile(wt, 5), '{"summary":"done","commit":""}');
  const wjobs = [
    { id: 5, agent: "devin", status: "running", dir: repo, worktree: wt, startedAt: 1 },
    { id: 6, agent: "devin", status: "running", dir: repo, startedAt: 2 },
  ];
  m = matchJob("Devin finished", wjobs);
  assert.equal(m.job, 5, "the copy with the done file is matched");
  assert.equal(m.dir, wt, "the worktree is inspected, not the main repo");
}

// inspectJobDir on a clean repo.
const info = inspectJobDir(repo, 99);
assert.match(info, /no done file yet/);
assert.match(info, /worktree clean|uncommitted/);

// logSaysFinished: her headless jobs' <id>.log tails are the finish signal.
assert.equal(logSaysFinished(""), false);
assert.equal(logSaysFinished(undefined), false);
assert.equal(logSaysFinished(null), false);
assert.equal(logSaysFinished("still working on the refactor\nno news"), false);
assert.equal(logSaysFinished("all tests passed\nGrok finished the task"), true);
assert.equal(logSaysFinished("wrote .constance/done-7.json and stopped"), true, "a done-file mention counts as finished");
assert.equal(logSaysFinished(`pad\n${"x".repeat(5000)}\nfinished`), true, "only the last ~4 KB is read");
assert.equal(logSaysFinished(`finished\n${"x".repeat(5000)}\nstill going`), false, "a finish word outside the tail does not count");
assert.equal(logSaysFinished(42), false, "never throws on odd input");

// jobFinishSignal: same record shape as a matched agent-done notification,
// for each finish source (exit, log, done-file). No log text or bodies.
{
  const job = { id: 11, agent: "grok", summary: "s".repeat(200) };
  for (const source of ["exit", "log", "done-file"]) {
    const sig = jobFinishSignal(job, { source, runDir: repo });
    assert.equal(sig.agent, "grok");
    assert.equal(sig.kind, "agent-done");
    assert.equal(sig.source, source);
    assert.equal(sig.job, 11);
    assert.equal(sig.dir, repo);
    assert.equal(sig.summary.length, 120, "summary is clipped like notification summaries");
    assert.match(sig.inspection, /no done file yet|done file present/);
    assert.equal(sig.body, undefined, "no notification body is ever carried");
    assert.equal(sig.log, undefined, "no log text is ever carried");
  }
  const noDir = jobFinishSignal({ id: 12, agent: "devin" }, { source: "exit" });
  assert.equal(noDir.inspection, "no run dir");
  assert.equal(noDir.summary, "");
}

// recordSignal: appends like handleNotification, dedupes on job id, and
// recentSignals reads it back.
{
  const sigDir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-sig-"));
  const sig = jobFinishSignal({ id: 21, agent: "devin", summary: "did the thing" }, { source: "exit", runDir: repo });
  assert.equal(recordSignal(sigDir, sig), true, "first write succeeds");
  assert.equal(recordSignal(sigDir, { ...sig, source: "log" }), false, "same job id is a duplicate");
  assert.equal(recordSignal(sigDir, jobFinishSignal({ id: 22, agent: "grok", summary: "other" }, { source: "done-file", runDir: repo })), true, "a different job writes");
  const foreign = { at: Date.now(), agent: "codex", kind: "foreign" };
  assert.equal(recordSignal(sigDir, foreign), true);
  assert.equal(recordSignal(sigDir, { ...foreign, at: Date.now() + 1 }), true, "events without a job id are not deduped");
  const sigs = recentSignals(sigDir);
  assert.equal(sigs.length, 4);
  assert.equal(sigs[0].job, 21);
  assert.equal(sigs[0].source, "exit");
  assert.equal(sigs[1].job, 22);
  assert.equal(sigs[2].kind, "foreign");
  assert.ok(!/did the thing/.test(JSON.stringify(sigs[2])), "foreign events keep no text");
  fs.rmSync(sigDir, { recursive: true, force: true });
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-notify: tests passed");
