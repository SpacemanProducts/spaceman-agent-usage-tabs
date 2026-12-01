// constance-unreserve.mjs: findStuck flags jobs whose file reservations can
// never clear by themselves (dead pid on running/waiting, held with no
// running goal or a permanent heldReason); finished/conflict jobs are never
// stuck. clearStuck stops exactly the flagged jobs through the jobs store.
// The command side (`unreserve` lists, `unreserve --yes` clears) is covered
// through dispatch. State resolves at import time, so the fake HOME is set
// BEFORE the dynamic imports. Run: node bin/constance-unreserve.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-unreserve-")); break; } catch {}
}
assert.ok(root, "scratch root");
process.env.HOME = path.join(root, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
delete process.env.XDG_STATE_HOME;

const { store } = await import("./constance-ctx.mjs");
const { findStuck, clearStuck, stuckReason, permanentHeld } = await import("./constance-unreserve.mjs");
const { dispatch } = await import("./constance-commands.mjs");

const dead = () => false, alive = () => true;
const aliveOnly777 = (pid) => pid === 777;
const ids = (jobs) => jobs.map((j) => j.id);

// ---- findStuck: the stuck shapes --------------------------------------------
{
  const jobs = [
    { id: 1, agent: "devin", status: "running", pid: 4242, files: ["a.mjs"] },
    { id: 2, agent: "kilo", status: "waiting", pid: 0, files: ["b.mjs"] },
    { id: 3, agent: "agy", status: "held", heldReason: "low memory: 1.0 GiB free", files: ["c.mjs"] },
    { id: 4, agent: "devin", status: "held", heldReason: "not installed", files: ["d.mjs"] },
    { id: 5, agent: "grok", status: "finished", pid: 1, files: ["e.mjs"] },
    { id: 6, agent: "copilot", status: "conflict", pid: 1, files: ["f.mjs"] },
    { id: 7, agent: "devin", status: "accepted", files: ["g.mjs"] },
  ];
  // No goal running: held jobs are stuck whatever their reason; dead pids too.
  assert.deepEqual(ids(findStuck(jobs, { alive: dead, goalRunning: false })), [1, 2, 3, 4]);
  // Goal running: only the dead pids and the permanently-held job are stuck.
  assert.deepEqual(ids(findStuck(jobs, { alive: dead, goalRunning: true })), [1, 2, 4]);
  // Same jobs with live pids: the transient held job is the only survivor-free case.
  assert.deepEqual(ids(findStuck(jobs, { alive, goalRunning: true })), [4]);
  // finished/conflict/accepted are never stuck, even with a dead pid and no goal.
  assert.equal(findStuck(jobs.slice(4), { alive: dead, goalRunning: false }).length, 0);
}

// ---- stuckReason / permanentHeld ---------------------------------------------
assert.equal(permanentHeld("not installed"), true);
assert.equal(permanentHeld("interactive only: no headless mode"), true);
assert.equal(permanentHeld("bring-your-own-key: would charge"), true);
assert.equal(permanentHeld("low memory: 1.0 GiB free"), false);
assert.equal(permanentHeld("hit its limit"), false);
assert.equal(permanentHeld("sign-in needed"), false);
assert.equal(stuckReason({ status: "held", heldReason: "low memory" }, { goalRunning: false }), "held while no goal is running");
assert.equal(stuckReason({ status: "held", heldReason: "low memory" }, { goalRunning: true }), "");
assert.equal(stuckReason({ status: "running", pid: 5 }, { alive: dead }), "pid 5 is not running");
assert.equal(stuckReason({ status: "running", pid: 5 }, { alive }), "");
assert.equal(stuckReason({ status: "finished" }, { alive: dead, goalRunning: false }), "");

// ---- clearStuck through the store --------------------------------------------
store.update((s) => {
  s.goal = { id: "g1", status: "stopped", text: "t", dir: root };
  s.jobs = [
    { id: 1, agent: "devin", status: "running", pid: 4242, files: ["a.mjs"], worktree: "/wt/keep", branch: "b/keep" },
    { id: 2, agent: "kilo", status: "waiting", pid: 0, files: ["b.mjs"] },
    { id: 3, agent: "agy", status: "held", heldReason: "low memory", files: ["c.mjs"] },
    { id: 4, agent: "devin", status: "finished", pid: 1, files: ["d.mjs"], finishedAt: 1 },
    { id: 5, agent: "copilot", status: "running", pid: 777, files: ["e.mjs"] },
  ];
  return s;
});
{
  const s = store.read();
  const stuck = findStuck(s.jobs, { alive: aliveOnly777, goalRunning: false });
  assert.deepEqual(ids(stuck), [1, 2, 3]);
  const cleared = clearStuck(stuck, { alive: aliveOnly777 });
  assert.deepEqual(cleared.map((c) => c.id), [1, 2, 3]);
  const after = store.read();
  for (const id of [1, 2, 3]) {
    const j = after.jobs.find((x) => x.id === id);
    assert.equal(j.status, "stopped", `job ${id} stopped`);
    assert.ok(j.stoppedAt > 0, `job ${id} stoppedAt`);
    assert.match(j.note, /^unreserved: /, `job ${id} note`);
  }
  // Untouched: finished job and the running job whose pid is alive.
  assert.equal(after.jobs.find((x) => x.id === 4).status, "finished");
  assert.equal(after.jobs.find((x) => x.id === 5).status, "running");
  // Worktrees and branches are records only — never removed or rewritten.
  assert.equal(after.jobs.find((x) => x.id === 1).worktree, "/wt/keep");
  assert.equal(after.jobs.find((x) => x.id === 1).branch, "b/keep");
  // Clearing again finds nothing left to do.
  assert.deepEqual(clearStuck(findStuck(after.jobs, { alive: aliveOnly777, goalRunning: false }), { alive: aliveOnly777 }), []);
}

// A job that moved on between listing and clearing is left alone.
store.update((s) => { s.jobs = [{ id: 9, agent: "devin", status: "running", pid: 1, files: ["z.mjs"] }]; return s; });
{
  const listed = findStuck(store.read().jobs, { alive: dead, goalRunning: false });
  store.update((s) => { s.jobs[0].status = "finished"; s.jobs[0].finishedAt = 2; return s; });
  assert.deepEqual(clearStuck(listed, { alive: dead }), [], "a job that finished since the list is not stopped");
  assert.equal(store.read().jobs[0].status, "finished");
}

// ---- the command: list changes nothing, --yes clears --------------------------
const printed = [];
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (s) => { printed.push(String(s)); return true; };
const argv = process.argv;
const withArgv = (a, fn) => { process.argv = ["node", "constance.mjs", ...a]; try { return fn(); } finally { process.argv = argv; } };
const lastOut = () => printed.splice(0).join("").trim();

store.update((s) => {
  s.goal = { id: "g2", status: "running", text: "t", dir: root };
  s.jobs = [
    { id: 11, agent: "devin", status: "running", pid: 31337, files: ["x.mjs", "y.mjs"] },
    { id: 12, agent: "kilo", status: "held", heldReason: "low memory: 1 GiB free", files: ["q.mjs"] },
    { id: 13, agent: "agy", status: "finished", files: ["r.mjs"], finishedAt: 1 },
  ];
  return s;
});
// The store's alive() sees pid 31337 — pick a pid that is surely dead instead.
store.update((s) => { s.jobs[0].pid = 2 ** 22 + 12345; return s; });

await withArgv(["unreserve"], () => dispatch("unreserve", {}));
const listText = lastOut();
assert.match(listText, /11\. devin — running — pid \d+ is not running — files: x\.mjs, y\.mjs/);
assert.match(listText, /unreserve --yes/);
// Listing changed nothing.
assert.equal(store.read().jobs.find((x) => x.id === 11).status, "running");
assert.equal(store.read().jobs.find((x) => x.id === 12).status, "held");

await withArgv(["unreserve", "--json"], () => dispatch("unreserve", {}));
const rows = JSON.parse(lastOut());
assert.equal(rows.length, 1);
assert.deepEqual({ id: rows[0].id, agent: rows[0].agent, status: rows[0].status }, { id: 11, agent: "devin", status: "running" });
assert.deepEqual(rows[0].files, ["x.mjs", "y.mjs"]);
assert.match(rows[0].reason, /is not running/);

await withArgv(["unreserve", "--yes"], () => dispatch("unreserve", {}));
const clearedText = lastOut();
assert.match(clearedText, /Job 11 \(devin\): was running/);
assert.match(clearedText, /files freed: x\.mjs, y\.mjs/);
const done = store.read();
assert.equal(done.jobs.find((x) => x.id === 11).status, "stopped");
assert.ok(done.jobs.find((x) => x.id === 11).note.startsWith("unreserved:"));
assert.equal(done.jobs.find((x) => x.id === 12).status, "held", "transient held under a running goal keeps waiting");
assert.equal(done.jobs.find((x) => x.id === 13).status, "finished");
assert.ok(store.readLog().some((e) => e.kind === "note" && /unreserve: cleared 1 stuck job/.test(e.text)));

// --yes with nothing stuck prints the calm line.
await withArgv(["unreserve", "--yes"], () => dispatch("unreserve", {}));
assert.match(lastOut(), /No stuck jobs/);

process.stdout.write = realWrite;
fs.rmSync(root, { recursive: true, force: true });
console.log("constance-unreserve.test.mjs: ok");
