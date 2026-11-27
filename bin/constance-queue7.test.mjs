// The ready queue's agent-aware scan (bin/constance-queue.mjs scanTasks /
// waitNotes): an agent-less task goes to any free copy agent instead of
// waiting for the finishing agent, a blocked task (busy files or an
// unavailable/full agent) never stalls the tasks behind it, and each waiting
// reason is reported once — only when it changes — via waitNotes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addTask, pendingTasks, readyTasks, scanTasks, waitNotes } from "./constance-queue.mjs";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-queue7-home-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-queue7-"));
const proj = "/home/u/proj-q7";
const ids = (list) => list.map((t) => t.id);
const byId = (tasks, id) => tasks.find((t) => t.id === id);

// --- Agent-less tasks take free copy agents, slots are consumed in order ---
{
  const p = "/home/u/proj-free";
  const u1 = addTask(p, { task: "unpinned one" }, dir);
  const u2 = addTask(p, { task: "unpinned two" }, dir);
  const u3 = addTask(p, { task: "unpinned three" }, dir);
  const u4 = addTask(p, { task: "unpinned four" }, dir);
  // devin has 2 slots, kilo 1: the first three picks fill them in order.
  const s1 = scanTasks(p, { agents: { devin: 2, kilo: 1 } }, dir);
  assert.deepEqual(ids(s1.ready), [u1.id, u2.id, u3.id]);
  assert.equal(s1.ready[0].agent, "devin"); assert.equal(s1.ready[1].agent, "devin");
  assert.equal(s1.ready[2].agent, "kilo", "devin's slots are spent, so kilo takes the third");
  assert.equal(byId(s1.tasks, u4.id).waitReason, "no free copy agent");
  // copyAgents order is the caller's preference, not the object key order.
  const s2 = scanTasks(p, { agents: { devin: 1, kilo: 1 }, copyAgents: ["kilo", "devin"] }, dir);
  assert.equal(s2.ready[0].agent, "kilo");
  // The assignment is in memory only: the stored task keeps agent "".
  assert.equal(pendingTasks(p, dir).find((t) => t.id === u1.id).agent, "");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).projects[p].find((t) => t.id === u1.id).agent, "");
}

// --- A pinned task needs its own agent's free slot ---
{
  const p = "/home/u/proj-pin";
  const d1 = addTask(p, { task: "devin one", agent: "devin" }, dir);
  const d2 = addTask(p, { task: "devin two", agent: "devin" }, dir);
  const g1 = addTask(p, { task: "grok one", agent: "grok" }, dir);
  const s = scanTasks(p, { agents: { devin: 1, kilo: 2 } }, dir);
  assert.deepEqual(ids(s.ready), [d1.id], "one devin slot: only the first devin task is ready");
  assert.equal(byId(s.tasks, d2.id).waitReason, "devin has no free slot");
  assert.equal(byId(s.tasks, g1.id).waitReason, "grok is unavailable", "an agent missing from the map is unavailable");
  // readyTasks returns just the ready list, same as before.
  assert.deepEqual(ids(readyTasks(p, { agents: { devin: 1, kilo: 2 } }, dir)), [d1.id]);
}

// --- Blocked tasks never stall the ones behind them ---
{
  const p = "/home/u/proj-stall";
  const b1 = addTask(p, { task: "busy files", files: ["a.js", "b.js"] }, dir);
  const b2 = addTask(p, { task: "gone agent", agent: "cursor" }, dir);
  const ok = addTask(p, { task: "still goes", files: ["c.js"] }, dir);
  const share = addTask(p, { task: "shares c.js", files: ["c.js"] }, dir);
  const s = scanTasks(p, { busyFiles: ["a.js"], agents: { devin: 1 } }, dir);
  // b1 waits on files, b2 on its agent, ok is picked (and claims c.js for a
  // copy agent), share then waits on the file ok just claimed.
  assert.deepEqual(ids(s.ready), [ok.id]);
  assert.equal(s.ready[0].agent, "devin");
  assert.equal(byId(s.tasks, b1.id).waitReason, "files busy: a.js");
  assert.equal(byId(s.tasks, b2.id).waitReason, "cursor is unavailable");
  assert.equal(byId(s.tasks, share.id).waitReason, "files busy: c.js", "a file claimed by an earlier pick blocks the next task");
  assert.deepEqual(ids(s.tasks), [b1.id, b2.id, ok.id, share.id], "tasks keeps every scanned task, ready or not");
}

// --- Without `agents` the old behaviour is unchanged ---
{
  const p = "/home/u/proj-old";
  const a = addTask(p, { task: "pinned grok", agent: "grok", files: ["x.js"] }, dir);
  const b = addTask(p, { task: "unpinned" }, dir);
  const c = addTask(p, { task: "pinned devin", agent: "devin", files: ["y.js"] }, dir);
  assert.deepEqual(ids(readyTasks(p, { busyFiles: ["x.js"] }, dir)), [b.id, c.id],
    "no agents map: pins are not filtered and agent-less tasks stay eligible");
  assert.equal(a.agent, "grok");
  // agents: {} means nobody has a slot: pinned tasks are unavailable, agent-less have no copy agent.
  const s = scanTasks(p, { agents: {} }, dir);
  assert.deepEqual(s.ready, []);
  assert.equal(byId(s.tasks, a.id).waitReason, "grok is unavailable");
  assert.equal(byId(s.tasks, b.id).waitReason, "no free copy agent");
  assert.equal(byId(s.tasks, c.id).waitReason, "devin is unavailable");
}

// --- waitNotes reports each reason once, only when it changes ---
{
  const p = "/home/u/proj-notes";
  const w1 = addTask(p, { task: "waits on files", files: ["w.js"] }, dir);
  const w2 = addTask(p, { task: "waits on agent", agent: "grok" }, dir);
  const ok = addTask(p, { task: "free" }, dir);
  const prev = new Map();
  const sweep = (opts) => waitNotes(scanTasks(p, opts, dir).tasks, prev);

  let notes = sweep({ busyFiles: ["w.js"], agents: { devin: 1 } });
  assert.deepEqual(notes.map((n) => n.id).sort(), [w1.id, w2.id].sort(), "both blocked tasks report once");
  assert.deepEqual(notes.find((n) => n.id === w1.id), { id: w1.id, task: "waits on files", reason: "files busy: w.js" });
  assert.equal(notes.find((n) => n.id === w2.id).reason, "grok is unavailable");
  assert.equal(sweep({ busyFiles: ["w.js"], agents: { devin: 1 } }).length, 0, "same reasons next sweep: nothing new");

  // w1's file frees but its agent... it is agent-less, so it becomes ready:
  // its prev entry is dropped. Blocked again with the same reason -> reported again.
  notes = sweep({ agents: { devin: 2 } });
  assert.deepEqual(notes, [], "w1 is ready now, w2 still waits on grok");
  notes = sweep({ busyFiles: ["w.js"], agents: { devin: 2 } });
  assert.deepEqual(notes.map((n) => n.id), [w1.id], "w1 blocked again with the same reason is news again");
  assert.deepEqual(sweep({ busyFiles: ["w.js"], agents: { devin: 2 } }), [], "and then quiet");

  // A changed reason is reported: w2's agent appears but has no slot.
  notes = sweep({ busyFiles: ["w.js"], agents: { devin: 2, grok: 0 } });
  assert.deepEqual(notes.map((n) => [n.id, n.reason]), [[w2.id, "grok has no free slot"]]);

  // A plain object works as prev too.
  const prevObj = {};
  const n1 = waitNotes(scanTasks(p, { agents: {} }, dir).tasks, prevObj);
  assert.ok(n1.length >= 2, "object prev reports the same way");
  assert.equal(waitNotes(scanTasks(p, { agents: {} }, dir).tasks, prevObj).length, 0);
}

// --- goal filter and limit still apply with agents ---
{
  const p = "/home/u/proj-goal";
  const g1 = addTask(p, { task: "goal A", agent: "devin", goal: "A" }, dir);
  const g2 = addTask(p, { task: "goal B", agent: "devin", goal: "B" }, dir);
  const s = scanTasks(p, { goal: "B", agents: { devin: 5 } }, dir);
  assert.deepEqual(ids(s.ready), [g2.id], "only the running goal's tasks are scanned");
  const l = scanTasks(p, { goal: undefined, agents: { devin: 1 }, limit: 1 }, dir);
  assert.deepEqual(ids(l.ready), [g1.id], "limit still caps the picks");
  assert.equal(l.tasks.length, 1, "tasks stops where the scan did");
}

fs.rmSync(dir, { recursive: true, force: true });
console.log("constance-queue7: tests passed");
