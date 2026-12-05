// Item 1 (1.67): long background runs are tracked in the handoff and a goal never
// ends "moved nothing" while one is alive or finished unread. Driven with a fake
// slow job (`sleep 1; exit 3`) through the real pieces: the `C handoff run start`
// command (in a mktemp fake HOME + XDG state, scratch project outside the plugin
// folder), memoryOf, renderHandoff, progressMark and nextStep.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeScratchDir } from "./scratch-root.mjs";
import { startRun, addRun, probeRun, runsMark, unreadOrAlive, markRead } from "./constance-bgruns.mjs";
import { memoryOf, renderHandoff } from "./constance-handoff.mjs";
import { nextStep, progressMark, stepPrompt, MAX_NUDGES } from "./constance-steps.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const root = makeScratchDir("constance-bgruns-");
const waitFor = (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; execFileSync("sleep", ["0.1"]); } return false; };

try {
  // A goal that would end: nothing open, steps done, and stalled past the nudges.
  const ending = { openItems: [], inFlight: [], reviewable: [], stepsDone: 3, nudges: MAX_NUDGES, lastMark: "m", mark: "m" };
  assert.deepEqual(nextStep(ending), { action: "done", why: "nothing open" }, "no runs: ends as before");
  const stalled = { ...ending, openItems: [{ n: 1, state: "todo", jobs: [1] }] };
  assert.equal(nextStep(stalled).why, "no progress after the nudges", "no runs: the nudge cap still ends it");
  assert.deepEqual(nextStep({ ...stalled, runs: { alive: [], unread: [] } }), nextStep(stalled), "empty runs change nothing");

  // The fake slow job.
  const mem = { runs: [] };
  const r = startRun({ cmd: "sleep 1; exit 3", dir: root, runsDir: path.join(root, "runs"), label: "fake slow" });
  addRun(mem, r);
  assert.equal(probeRun(mem.runs[0]).state, "running");
  const markRunning = progressMark({ jobs: [], items: [], runs: runsMark(mem.runs) });
  let v = unreadOrAlive(mem.runs);
  assert.deepEqual(v, { alive: [1], unread: [] });
  let s = nextStep({ ...stalled, runs: v });
  assert.equal(s.action, "wait", "a live run never lets the goal end moved-nothing");
  assert.match(s.why, /R1 still going/);
  assert.equal(nextStep({ ...ending, runs: v }).action, "wait", "nor end as nothing-open");
  // Practice and an owner flag still end: those aren't "moved nothing".
  assert.equal(nextStep({ ...ending, needsOwner: true, runs: v }).action, "done");

  assert.ok(waitFor(() => probeRun(mem.runs[0]).state === "finished"), "the fake job finishes");
  assert.deepEqual(probeRun(mem.runs[0]), { state: "finished", code: 3 });
  const markDone = progressMark({ jobs: [], items: [], runs: runsMark(mem.runs) });
  assert.notEqual(markDone, markRunning, "a run finishing moves the progress mark");
  v = unreadOrAlive(mem.runs);
  assert.deepEqual(v, { alive: [], unread: [1] });
  s = nextStep({ ...stalled, runs: v });
  assert.equal(s.action, "plan", "a finished unread run gets a step that reads it");
  assert.deepEqual(s.runs, [1]);
  assert.match(stepPrompt({ kind: "plan", handoff: "h", runs: s.runs }), /R1 finished since the last step: read the exit code/);
  assert.doesNotMatch(stepPrompt({ kind: "plan", handoff: "h" }), /Background run/, "no runs: no line in the prompt");

  // The handoff shows it, and memoryOf keeps runs (it used to drop unknown keys).
  const goal = { id: "g1", text: "goal", status: "running", startedAt: Date.now(), handoff: mem };
  assert.equal(memoryOf(goal).runs.length, 1);
  let text = renderHandoff({ goal });
  assert.match(text, /## Background runs\n- R1 · pid \d+ · FINISHED exit 3 \(not read yet\)/);
  assert.equal(markRead(mem, [1]), 1);
  assert.deepEqual(unreadOrAlive(mem.runs), { alive: [], unread: [] });
  assert.deepEqual(nextStep({ ...stalled, runs: unreadOrAlive(mem.runs) }), nextStep(stalled), "once read, the goal may end");
  assert.notEqual(progressMark({ jobs: [], items: [], runs: runsMark(mem.runs) }), markDone, "reading moves the mark too");
  assert.doesNotMatch(renderHandoff({ goal: { ...goal, handoff: {} } }), /Background runs/, "no runs: no section");

  // A run that died without an exit file is "gone" and unread, never running.
  const dead = { runs: [] };
  addRun(dead, { pid: 2 ** 22 + 12345, exitFile: path.join(root, "never.exit") });
  assert.deepEqual(unreadOrAlive(dead.runs), { alive: [], unread: [1] });

  // The real command: `C handoff run start` in a fake HOME with a running goal.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bgruns-home-"));
  const project = path.join(root, "proj");
  fs.mkdirSync(project);
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: path.join(home, "state"), CONSTANCE_INSTANCE: "" };
  const sdir = path.join(home, "state", "omarchy/agent-usage-tabs/constance");
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, "jobs.json"), JSON.stringify({ nextId: 1, jobs: [], goal: { id: "g2", text: "goal", status: "running", dir: project, startedAt: Date.now(), items: ["one"] } }));
  const C = (...a) => execFileSync("node", [CLI, ...a], { env, encoding: "utf8", cwd: project });
  const said = C("handoff", "run", "start", "--cmd", "sleep 1; exit 0", "--label", "suite");
  assert.match(said, /run R1 started: pid \d+, exit file .*\.exit/);
  let st = JSON.parse(fs.readFileSync(path.join(sdir, "jobs.json"), "utf8"));
  const run = st.goal.handoff.runs[0];
  assert.ok(run.pid > 0 && run.exitFile.startsWith(sdir), "pid and exit file recorded in the handoff memory");
  assert.ok(waitFor(() => fs.existsSync(run.exitFile)));
  assert.match(C("handoff"), /R1 · pid \d+ · FINISHED exit 0 \(not read yet\)/, "the handoff file shows the finished run");
  assert.match(C("handoff", "run", "read", "R1"), /1 run marked read/);
  st = JSON.parse(fs.readFileSync(path.join(sdir, "jobs.json"), "utf8"));
  assert.ok(st.goal.handoff.runs[0].readAt, "read is recorded");
  assert.match(C("handoff", "run", "add", "--pid", "4242", "--exit", "/nonexistent.exit"), /run R2 tracked/);
  assert.throws(() => execFileSync("node", [CLI, "handoff", "run", "add", "--exit", "x"], { env, stdio: "pipe" }), /Usage: handoff run add/);
  // Ordinary handoff commands still work and keep the runs.
  C("handoff", "decide", "keep going");
  st = JSON.parse(fs.readFileSync(path.join(sdir, "jobs.json"), "utf8"));
  assert.equal(st.goal.handoff.runs.length, 2, "a decision never drops the tracked runs");
  fs.rmSync(home, { recursive: true, force: true });
  console.log("constance-bgruns.wiring: all ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
