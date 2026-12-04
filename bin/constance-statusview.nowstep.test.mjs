// constance-statusview.mjs: board.now carries nowStep()'s one next step right
// after the Now line's reason — a paused goal and a needs-owner goal each get
// their step, a running goal gets none. Same fake-HOME harness as
// constance-statusview.reasons.test.mjs; the state dir is a makeScratchDir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { makeScratchDir } from "./scratch-root.mjs";

const root = makeScratchDir("constance-statusview-nowstep-", { bases: ["/var/tmp", os.tmpdir()] });
assert.ok(root, "scratch root");
const home = path.join(root, "home");
const project = path.join(root, "project");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(project, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

const V = await import("./constance-statusview.mjs");
const { nowStep } = await import("./constance-board.mjs");
const { store } = await import("./constance-ctx.mjs");
V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

const now = Date.now();
fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({
  generatedAt: Date.now(),
  agents: [{ id: "claude", installed: true, signedIn: true,
    limits: [{ title: "Weekly", percent: 0.2 }] }],
}));
const writeJobs = (goal) => fs.writeFileSync(store.file, JSON.stringify({ goal, jobs: [], next: 1, guards: {} }));
const base = { id: "g1", text: "1. Do a thing", dir: project, items: ["Do a thing"], startedAt: now - 3600e3 };

// ---- paused goal: board.now carries the paused step ----
writeJobs({ ...base, status: "paused", pauseReason: "waiting for a reset" });
{
  const step = nowStep({ goal: { ...base, status: "paused" }, goalQueue: [], queuePaused: "", queueHeld: false });
  assert.ok(step, "paused goal has a step");
  const now = V.statusPayload().board.now;
  assert.ok(now.includes(step), `board.now missing paused step: ${now}`);
}

// ---- needs-owner goal: board.now carries its step ----
writeJobs({ ...base, status: "stopped", needsOwner: "Pick a database." });
{
  const step = nowStep({ goal: { ...base, status: "stopped", needsOwner: "Pick a database." }, goalQueue: [], queuePaused: "", queueHeld: false });
  assert.ok(step, "needs-owner goal has a step");
  const now = V.statusPayload().board.now;
  assert.ok(now.includes(step), `board.now missing needs-owner step: ${now}`);
}

// ---- running goal: board.now carries no step ----
writeJobs({ ...base, status: "running" });
{
  assert.equal(nowStep({ goal: { ...base, status: "running" }, goalQueue: [], queuePaused: "", queueHeld: false }), "",
    "a running goal has no step");
  const now = V.statusPayload().board.now;
  assert.ok(!now.includes("Answer it") && !now.includes("retries by itself") && !now.includes("Press Resume queue")
    && !now.includes("Press Start next"), `running goal's board.now has a step: ${now}`);
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-statusview.nowstep.test.mjs: ok");
