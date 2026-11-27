// constance-instances.goalqueue.test.mjs — the item-8 goal-queue half: two
// Constance instances' goal queues under one XDG_STATE_HOME. One child process
// runs with CONSTANCE_INSTANCE unset (instance A, the unchanged `constance/`
// state dir) and one with "B" (`constance-b/`). Each adds a goal through the
// real wiring — constance-ctx.mjs's store.dir, resolved from CONSTANCE_INSTANCE
// at import — and B also pauses its queue. A's goal-queue.json must stay at the
// old path, a pre-seeded legacy goal-queue.json there must still load, and B's
// add/pause must never touch A's file. Everything lives in a mktemp root and
// is removed afterwards.
// Run: node bin/constance-instances.goalqueue.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BIN = path.dirname(fileURLToPath(import.meta.url));
const CTX = "file://" + path.join(BIN, "constance-ctx.mjs");
const GQ = "file://" + path.join(BIN, "constance-goalqueue.mjs");

// Scratch root under /var/tmp first (same rule as constance-testkit.mjs).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-gqinst-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");

try {
  const state = path.join(root, "state"), home = path.join(root, "home");
  const proj = path.join(root, "proj");
  const tabs = path.join(state, "omarchy/agent-usage-tabs");
  const dirA = path.join(tabs, "constance"), dirB = path.join(tabs, "constance-b");
  for (const d of [dirA, home, proj]) fs.mkdirSync(d, { recursive: true });

  // A goal-queue.json from before instances existed still loads on the old path.
  const legacy = { goals: [{ id: "old-goal", text: "a goal queued before instances", dir: proj, addedAt: 1 }], paused: "", ownerPaused: false, ownerPausedAt: 0 };
  fs.writeFileSync(path.join(dirA, "goal-queue.json"), JSON.stringify(legacy, null, 2) + "\n");

  // One child per instance. CONSTANCE_* is stripped so nothing leaks in from a
  // parent Constance run; only CONSTANCE_INSTANCE differs (unset = A).
  const envFor = (inst) => {
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(home, ".local/share") };
    for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
    if (inst) env.CONSTANCE_INSTANCE = inst;
    return env;
  };
  // `body` runs inside the child after the imports; it must set `out`.
  const child = (inst, body) => spawnSync(process.execPath, ["--input-type=module", "-e", `
    const ctx = await import(${JSON.stringify(CTX)});
    const gq = await import(${JSON.stringify(GQ)});
    const dir = ctx.store.dir;
    ${body}
    process.stdout.write("RESULT " + JSON.stringify(out));
  `], { env: envFor(inst), encoding: "utf8", timeout: 60000 });

  // A (unset) adds a goal and only reads; B adds a goal and pauses its queue.
  const goalDir = JSON.stringify(proj);
  const rA = child(null, `
    const before = gq.readGoalQueue(dir);
    gq.addGoal(dir, { text: "goal for instance A", dir: ${goalDir} });
    const after = gq.readGoalQueue(dir);
    const out = { dir, before: before.goals.map((g) => g.text), after };
  `);
  assert.equal(rA.status, 0, `instance A child failed: ${rA.stderr}${rA.stdout}`);
  const resA = JSON.parse(rA.stdout.trim().split("\n").at(-1).slice(7));

  // Snapshot A's file, then let B add and pause: A's bytes must not move.
  const fileA = path.join(dirA, "goal-queue.json");
  const bytesA = fs.readFileSync(fileA);

  const rB = child("B", `
    gq.addGoal(dir, { text: "goal for instance B", dir: ${goalDir} });
    gq.holdQueue(dir);
    const after = gq.readGoalQueue(dir);
    const out = { dir, after };
  `);
  assert.equal(rB.status, 0, `instance B child failed: ${rB.stderr}${rB.stdout}`);
  const resB = JSON.parse(rB.stdout.trim().split("\n").at(-1).slice(7));

  // Each instance's queue lives in its own state dir — A on the unchanged path.
  assert.equal(resA.dir, dirA, "instance A's queue dir is not the old constance/ path");
  assert.equal(resB.dir, dirB, "instance B's queue dir is not the constance-b/ sibling");
  assert.equal(fs.realpathSync(fileA), fs.realpathSync(path.join(resA.dir, "goal-queue.json")));
  assert.ok(fs.existsSync(path.join(resB.dir, "goal-queue.json")), "B's queue file missing");

  // The legacy file on A's old path still loads, alongside A's new goal.
  assert.deepEqual(resA.before, ["a goal queued before instances"], "A did not read the legacy goal-queue.json");
  assert.deepEqual(resA.after.goals.map((g) => g.text).sort(),
    ["a goal queued before instances", "goal for instance A"].sort(), "A's queue lost or gained goals");
  assert.equal(resA.after.ownerPaused, false, "A's queue is not paused");

  // B's queue holds only its own goal, paused by its own holdQueue().
  assert.deepEqual(resB.after.goals.map((g) => g.text), ["goal for instance B"]);
  assert.equal(resB.after.ownerPaused, true, "B's queue was not paused");

  // B's add and pause never changed A's goal-queue.json.
  assert.deepEqual(fs.readFileSync(fileA), bytesA, "B's queue change rewrote A's goal-queue.json");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-instances.goalqueue: ok");
