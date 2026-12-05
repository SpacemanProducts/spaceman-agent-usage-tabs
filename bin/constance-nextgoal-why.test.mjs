// Item 4 (1.67): when a goal ends and the next queued goal does not start by
// itself, the Now line says why in plain words — queue paused, waiting for
// approval, the goal ended needing the owner, or the goal stopped — for each of
// instances A, B and C. Driven through the real `constance status` board in a
// mktemp fake HOME + XDG state (each instance has its own state dir: A the base,
// B/C the -b/-c siblings). An ordinary finished goal with a takeable next goal
// must not trigger any of the reasons, and one instance's state never leaks
// into another's line.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { nowLine, nowStep } from "./constance-board.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "nextgoal-why-"));
process.on("exit", () => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} });
const state = path.join(home, "state");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const base = path.join(tabs, "constance");
const dirOf = (inst) => (inst === "A" ? base : `${base}-${inst.toLowerCase()}`);
const proj = path.join(home, "proj");
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true }));
const proc = path.join(home, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

const queued = (extra = {}) => ({ id: "q1", text: "next goal", dir: proj, addedAt: Date.now(), ...extra });
const ended = (extra = {}) => ({ id: "g1", text: "1. one", items: ["one"], dir: proj, status: "done", startedAt: Date.now() - 3600e3, endedAt: Date.now() - 60e3, ...extra });
const CASES = {
  "queue paused": { goal: ended(), queue: { goals: [queued()], paused: "", ownerPaused: true, ownerPausedAt: Date.now() },
    line: /^Queue paused: 1 goal waits for Resume queue\./, step: /Press Resume queue/ },
  "waiting for approval": { goal: ended(), queue: { goals: [queued({ needsApproval: true })], paused: "" },
    line: /^The next goal waits for your approval on the laptop\./, step: /Press Approve on it in the queue\./ },
  "needs the owner": { goal: ended({ needsOwner: "the tests need a real device" }), queue: { goals: [queued()], paused: "the tests need a real device" },
    line: /^She stopped: the tests need a real device The queue waits for you\./, step: /Answer it, then press Start next\./ },
  "goal stopped": { goal: ended({ status: "stopped" }), queue: { goals: [queued()], paused: "you stopped her" },
    line: /^The goal was stopped, so the next goal waits for you\./, step: /Press Start next to move on\./ },
};
const REASONS = /Queue paused|waits for your approval|She stopped|was stopped|queue is paused/;

const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(home, ".local", "share"), TMPDIR: path.join(home, "tmp"), CONSTANCE_PROC: proc };
fs.mkdirSync(env.TMPDIR, { recursive: true });
const seed = (inst, c) => {
  const d = dirOf(inst);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "jobs.json"), JSON.stringify({ goal: c.goal, jobs: [], next: 1, guards: {} }));
  fs.writeFileSync(path.join(d, "goal-queue.json"), JSON.stringify(c.queue));
};
const nowOf = (inst) => {
  const r = spawnSync("node", [CLI, "status"], { env: { ...env, CONSTANCE_INSTANCE: inst }, encoding: "utf8", cwd: proj });
  assert.equal(r.status, 0, `status ${inst}: ${r.stderr}`);
  return JSON.parse(r.stdout).board.now;
};

let checked = 0;
for (const inst of ["A", "B", "C"]) {
  const others = ["A", "B", "C"].filter((x) => x !== inst);
  for (const [name, c] of Object.entries(CASES)) {
    seed(inst, c);
    // The other instances: an ordinary finished goal with a takeable next goal.
    for (const o of others) seed(o, { goal: ended(), queue: { goals: [queued()], paused: "" } });
    const line = nowOf(inst);
    assert.match(line, c.line, `${inst} / ${name}: ${line}`);
    assert.match(line, c.step, `${inst} / ${name} names the next step: ${line}`);
    for (const o of others) {
      const ol = nowOf(o);
      assert.doesNotMatch(ol, REASONS, `${o} must not show ${inst}'s reason (${name}): ${ol}`);
      assert.match(ol, /^Free\. Last goal finished\. 1 goal queued\./, `${o} ordinary: ${ol}`);
    }
    checked++;
  }
}
assert.equal(checked, 12, "4 cases x 3 instances");

// Ordinary inputs never trigger a reason: no queue, an empty queue, a queue where
// only a later goal needs approval, or a running goal.
assert.doesNotMatch(nowLine({ goal: ended(), goalQueue: [] }), REASONS);
assert.doesNotMatch(nowLine({ goal: ended(), goalQueue: [queued(), queued({ id: "q2", needsApproval: true })] }), REASONS, "a takeable goal goes first");
assert.equal(nowLine({ goal: ended({ status: "stopped" }) }), "Free. Last goal was stopped.", "stopped with nothing queued stays as before");
assert.doesNotMatch(nowLine({ goal: ended({ status: "running" }), goalQueue: [queued({ needsApproval: true })] }), REASONS, "a running goal says what it does");
assert.equal(nowStep({ goal: ended(), goalQueue: [queued()] }), "");
console.log("constance-nextgoal-why: all ok (12 instance cases)");
