// Constance's plain CLI commands, end to end in a fresh scratch world (the
// shared setup lives in constance-testkit.mjs — every file gets its own mktemp
// fake HOME). No goal ever runs here: these are the commands she or the owner
// can call without the loop — status, agents, pace, queue, backlog, handoff,
// note, log, summary and the other read-only/plain ones — plus the CLI-level
// assertions moved out of constance.test.mjs (start refusals, the copy-limit
// setting, spare off, remote status, route picks, spec/split/batchreview).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";
import { copiesFor } from "./constance-ramp.mjs";

const { root, repo, tabs, fakeHome, env, run, status, writeData, git } = makeWorld("constance-cli-");

// `start` refusals that need no running goal: a goal text first, never the home
// folder itself (the panel's fallback when no folder is picked), nor anything
// above it.
assert.match(run("start", "--dir", repo, "--goal", "").stderr, /goal first/);
{
  const r = run("start", "--dir", fakeHome, "--goal", "tidy up");
  assert.notEqual(r.status, 0); assert.match(r.stderr, /never works in your home folder/);
  assert.notEqual(run("start", "--dir", root, "--goal", "tidy up").status, 0, "nor anything above it");
  assert.equal(status().goal, null, "no goal was started");
}

// Plain commands on a fresh world: no goal has run yet.
{
  const s = status();
  assert.equal(s.goal, null); assert.deepEqual(s.jobs, []);
  const ag = run("agents").stdout;
  assert.match(ag, /grok/); assert.match(ag, /devin/);
  assert.ok(run("pace").stdout.trim().length > 0, "pace prints a reading");
  // queue and backlog need a project: refused without one, empty with one.
  assert.match(run("queue").stderr, /No goal is running/);
  assert.match(run("backlog").stderr, /No goal is running/);
  assert.match(run("backlog", "--dir", repo).stdout, /backlog is empty/);
  // note lands in the log; log prints it back.
  assert.equal(run("note", "cli check note").stdout.trim(), "noted");
  assert.ok(status().log.some((l) => l.kind === "note" && /cli check note/.test(l.text)), "the note is in the log");
  assert.match(run("log").stdout, /cli check note/);
  // summary prints a board snapshot; handoff needs a running goal.
  assert.ok(run("summary").stdout.trim().length > 0);
  assert.match(run("handoff").stderr, /No goal/);
  assert.match(run("handoff", "bogus").stderr, /Usage: handoff/);
  // jobs/reviews/signals/scorecard/goals on an empty world.
  const j = JSON.parse(run("jobs").stdout);
  assert.equal(j.goal, null); assert.deepEqual(j.jobs, []);
  assert.deepEqual(JSON.parse(run("reviews").stdout), []);
  assert.deepEqual(JSON.parse(run("signals").stdout), []);
  assert.match(run("scorecard").stdout, /No reviewed jobs yet/);
  assert.deepEqual(JSON.parse(run("goals").stdout).goals, []);
}

// The owner's setting lowers the copy limit (and never raises it past the
// published max — Devin's live cap in constance-ramp's CAPS, not a constant).
const CAP = copiesFor("devin");
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceMaxCopies: 3 }));
assert.equal(status().copies.find((x) => x.agent === "devin").limit, 3, "constanceMaxCopies lowers the copy limit");
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceMaxCopies: CAP + 100 }));
assert.equal(status().copies.find((x) => x.agent === "devin").limit, CAP, "never above the published limit");
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false }));

// `remote` writes the summary and prints the path; the file has no paths in it.
{
  const rr = run("remote");
  assert.equal(rr.status, 0, rr.stderr);
  const rfile = path.join(tabs, "constance", "remote-status.txt");
  assert.equal(rr.stdout.trim(), rfile, "remote prints the path it wrote");
  const rtext = fs.readFileSync(rfile, "utf8");
  assert.match(rtext, /^Goal: /m);
  for (const p of [root, repo, tabs, fakeHome, "/home/", "/var/tmp"]) assert.ok(!rtext.includes(p), `no "${p}" in the remote status`);
}

// The setting turns use-it-or-lose-it off.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceUseItOrLoseIt: false }));
assert.match(run("spare", "--dir", repo).stdout, /use it or lose it is off/);
assert.equal(status().board.scorecard.spareOn, false);
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false }));

// `route` reports which model her step runs on.
{
  const rp = JSON.parse(run("route", "plan").stdout);
  assert.equal(rp.model, "opus"); assert.ok(rp.why.length > 0);
  assert.equal(JSON.parse(run("route", "bogus").stdout).model, "opus", "an unknown step routes to Opus");
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceMilk: 80 }));
  assert.equal(JSON.parse(run("route", "fix").stdout).model, "opus", "milk 80 routes fix to Opus");
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false }));
  assert.match(run("route").stderr, /Usage: route/);
}

// Second wiring pass commands: `spec` fills a job-spec template, `split`
// autosplits a goal text into jobs, `batchreview` says so when nothing merged
// waits for review.
{
  const sp = run("spec", "feature", "--what", "a frobnicate", "--files", "a.txt, b.txt", "--accept", "it frobnicated");
  assert.equal(sp.status, 0, sp.stderr);
  assert.match(sp.stdout, /Add a frobnicate\./);
  assert.match(sp.stdout, /Files: a\.txt, b\.txt/);
  assert.match(sp.stdout, /Done when: it frobnicated/);
  assert.match(run("spec", "bogus", "--what", "x", "--accept", "y").stderr, /unknown spec kind/);
  assert.match(run("spec", "test", "--accept", "y").stderr, /needs a what/);
  const sp2 = JSON.parse(run("split", "--goal", "1. first part\n2. second part", "--dir", repo, "--min", "2").stdout);
  assert.ok(Array.isArray(sp2) && sp2.length >= 2, "split returns jobs: " + JSON.stringify(sp2).slice(0, 300));
  assert.equal(sp2[0].item, 1);
  assert.match(run("batchreview").stdout, /No merged jobs are waiting for review/);
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-loop-cli: tests passed");
