// constance-handouts.fill.test.mjs — fillSlots() handing ready-queue tasks to
// copy agents: an agent-less task is assigned in memory to the first copy
// agent with a free slot (the stored task keeps agent ""), a task whose pick
// can't launch stays queued with its note logged once per process, a
// waitNotes() reason is logged once and not repeated on the next sweep, and a
// task pinned to a non-copy agent (grok) stays reachable instead of being
// marked unavailable. Practice mode is on and the machine is a fake /proc, so
// nothing real ever launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-fill-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const cdir = path.join(tabs, "constance");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj0, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
// A fake /proc: enough for readMachine() to report a healthy machine.
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");
process.env.CONSTANCE_PROC = proc;

// A real git repo for the project (briefFor/git checks in handOut).
execFileSync("git", ["init", "-q"], { cwd: proj0 });
execFileSync("git", ["-C", proj0, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj0, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj0, "a.txt"), "a\n");
execFileSync("git", ["-C", proj0, "add", "a.txt"]);
execFileSync("git", ["-C", proj0, "commit", "-qm", "init"]);
const proj = fs.realpathSync(proj0);

// Devin and grok judge available (fresh reading, every meter under the red
// line); kilo is simply absent, so a handoff to it is refused. Practice mode
// keeps every handoff a dry run — jobs are born finished, nothing launches.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
// Devin's copy limit is 1 here, so a single held copy takes every slot.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: true, constanceDevinPlanQuota: true, constanceMaxCopiesByAgent: { devin: 1 },
}));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

try {
  const H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  const { addTask, pendingTasks } = await import("./constance-queue.mjs");

  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; });
  const queueRaw = () => { try { return JSON.parse(fs.readFileSync(path.join(store.dir, "queue.json"), "utf8")).projects[proj] || []; } catch { return []; } };
  const stored = (id) => queueRaw().find((t) => t.id === id);
  const notes = (re) => store.readLog().filter((l) => re.test(l.text || ""));

  // 1. An agent-less task goes to devin, the first copy agent with a free
  //    slot; the stored task keeps agent "" (the pick is in memory only).
  const t1 = addTask(proj, { task: "agent-less hello", files: ["free.txt"], goal: "g1" }, store.dir);
  assert.equal(t1.agent, "");
  H.fillSlots();
  const j1 = store.read().jobs.find((j) => j.task === "agent-less hello");
  assert.ok(j1, "the agent-less task was handed out");
  assert.equal(j1.agent, "devin", "it went to the first copy agent with a free slot");
  assert.equal(stored(t1.id)?.status, "handed");
  assert.equal(stored(t1.id)?.agent, "", "the stored task keeps agent ''");

  // 2. Every devin slot taken and kilo absent from data.json (so judge()
  //    never clears it): the agent-less task has no copy agent to pick, stays
  //    queued, and the wait reason is logged once — a second sweep does not
  //    log it again.
  store.update((s) => { s.jobs.push({ id: 100, goal: "g1", agent: "devin", repo: proj, dir: proj, files: ["held.txt"], copy: 1, worker: "Devin 1", status: "held", createdAt: Date.now() }); });
  const t2 = addTask(proj, { task: "blocked agent-less", files: ["blocked.txt"], goal: "g1" }, store.dir);
  H.fillSlots();
  H.fillSlots();
  assert.equal(notes(/blocked agent-less.*stays queued|stays queued.*blocked agent-less/).length, 1, "one wait note for the refused handoff");
  assert.ok(pendingTasks(proj, store.dir, "g1").some((t) => t.id === t2.id), "the task stays queued");
  assert.equal(stored(t2.id)?.agent, "", "still no agent stored");

  // 3. A files-busy wait reason is a waitNotes() note: logged on the sweep it
  //    appears and not repeated while it stays the same.
  store.update((s) => { s.jobs.push({ id: 101, goal: "g1", agent: "grok", repo: proj, dir: proj, files: ["busy.txt"], status: "running", createdAt: Date.now(), startedAt: Date.now() }); });
  const t3 = addTask(proj, { task: "busy files task", files: ["busy.txt"], goal: "g1" }, store.dir);
  H.fillSlots();
  H.fillSlots();
  const busyNotes = notes(/busy files task/);
  assert.equal(busyNotes.length, 1, "the same wait reason is not logged twice");
  assert.match(busyNotes[0].text, /files busy: busy\.txt/);

  // 4. A task pinned to grok — a non-copy agent — is not marked unavailable:
  //    fillSlots keeps a slot for it and it is handed out.
  const t4 = addTask(proj, { task: "grok pinned task", files: ["grok.txt"], agent: "grok", goal: "g1" }, store.dir);
  H.fillSlots();
  const j4 = store.read().jobs.find((j) => j.task === "grok pinned task");
  assert.ok(j4, "the grok-pinned task was handed out");
  assert.equal(j4.agent, "grok");
  assert.equal(stored(t4.id)?.status, "handed");
  assert.ok(!notes(/grok pinned task.*unavailable|unavailable.*grok pinned task/).length, "it was never marked unavailable");

  // 5. Devin slot-free but unavailable (its meter is at the wall): an
  //    agent-less task skips it and goes to kilo, the next copy agent judge()
  //    clears. Devin's one slot is freed by dropping the held copy from 2.
  const writeData = (agents) => fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));
  const row = (id, percent) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Daily", percent }] });
  store.update((s) => { s.jobs = s.jobs.filter((j) => j.id !== 100); });
  writeData([row("devin", 0.95), row("kilo", 0.1), row("grok", 0.1)]);
  const t5 = addTask(proj, { task: "devin walled kilo free", files: ["kilo.txt"], goal: "g1" }, store.dir);
  H.fillSlots();
  const j5 = store.read().jobs.find((j) => j.task === "devin walled kilo free");
  assert.ok(j5, "the agent-less task was handed out while devin was unavailable");
  assert.equal(j5.agent, "kilo", "it went to kilo, not the slot-free but unavailable devin");
  assert.equal(stored(t5.id)?.status, "handed");

  // 6. Devin available again: it is first in PUBLISHED_MAX order, so the
  //    agent-less task goes back to devin while it has a free slot.
  writeData([row("devin", 0.1), row("kilo", 0.1), row("grok", 0.1)]);
  const t6 = addTask(proj, { task: "both free devin first", files: ["devin2.txt"], goal: "g1" }, store.dir);
  H.fillSlots();
  const j6 = store.read().jobs.find((j) => j.task === "both free devin first");
  assert.ok(j6, "the agent-less task was handed out");
  assert.equal(j6.agent, "devin", "an available devin with a free slot wins the pick");
  assert.equal(stored(t6.id)?.status, "handed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.fill: tests passed");
