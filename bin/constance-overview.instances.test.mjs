// constance-overview read(): one row per Constance instance state dir
// (constance, constance-b, constance-c, ...) built from each jobs.json. A missing
// dir is skipped by the caller's dir scan and never created on disk. Runs against
// mktemp dirs only, never the real home; removes its temp dirs when done.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-overview-instances-"));
process.env.HOME = path.join(root, "home");
process.env.XDG_STATE_HOME = path.join(root, "xdg-state");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });

const { read } = await import("./constance-overview.mjs");

const instances = [
  {
    id: "A", name: "constance", goal: "Alpha sweep.\n1. Collect.\n2. Report.",
    jobs: [
      { id: 1, items: [1], status: "running", agent: "devin" },
      { id: 2, items: [2], status: "accepted", agent: "devin" },
    ],
  },
  {
    id: "B", name: "constance-b", goal: "Beta fixes.\n1. Repro.\n2. Patch.\n3. Verify.",
    jobs: [
      { id: 1, items: [1], status: "running", agent: "devin" },
      { id: 2, items: [2], status: "accepted", agent: "devin" },
      { id: 3, items: [3], status: "accepted", agent: "grok" },
    ],
  },
  {
    id: "C", name: "constance-c", goal: "Gamma docs.\n1. Draft.\n2. Polish.",
    jobs: [
      { id: 1, items: [1], status: "running", agent: "devin" },
      { id: 2, items: [2], status: "waiting", agent: "grok" },
    ],
  },
];

const stateDir = (inst) => path.join(root, inst.name);
// The items each instance has confirmed with `check N`.
const TICKED = { A: [1], B: [2, 3] };

function seed(inst) {
  const dir = stateDir(inst);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs.json"), JSON.stringify({
    goal: { id: `g-${inst.id}`, dir: `/proj/${inst.id.toLowerCase()}`, status: "running", text: inst.goal,
      checked: Object.fromEntries((TICKED[inst.id] || []).map((n) => [n, "ok"])) },
    jobs: inst.jobs.map((j) => ({ ...j, goal: `g-${inst.id}` })),
  }));
  return { id: inst.id, stateDir: dir };
}

// Entries come from a scan of existing instance dirs, like the caller does: a
// missing dir simply isn't an entry.
const entries = () => instances
  .map((inst) => ({ id: inst.id, stateDir: stateDir(inst) }))
  .filter((e) => fs.existsSync(e.stateDir));

try {
  // Three instance dirs, one running Devin copy each, different goals.
  for (const inst of instances) seed(inst);
  let o = read(entries());
  assert.equal(o.rows.length, 3);
  assert.deepEqual(o.rows.map((x) => x.id), ["A", "B", "C"]);
  for (const [i, inst] of instances.entries()) {
    const row = o.rows[i];
    assert.equal(row.state, "running");
    assert.equal(row.goal, inst.goal.split("\n")[0]);
    assert.equal(row.devinsRunning, 1, `${inst.id} holds one running Devin copy`);
  }
  assert.equal(o.totalRunning, 3, "three running Devin copies across the pool");
  assert.deepEqual(o.rows.map((x) => x.itemsDone), ["1 of 2", "2 of 3", "0 of 2"],
    "ticked items are counted per instance");

  // constance-c disappears: two rows, no crash, and read() creates nothing.
  fs.rmSync(stateDir(instances[2]), { recursive: true, force: true });
  o = read(entries());
  assert.equal(o.rows.length, 2);
  assert.deepEqual(o.rows.map((x) => x.id), ["A", "B"]);
  assert.equal(o.totalRunning, 2);
  assert.equal(fs.existsSync(stateDir(instances[2])), false, "read() never recreates a missing dir");
  assert.deepEqual(fs.readdirSync(root).sort(), ["constance", "constance-b", "home", "xdg-state"],
    "nothing new on disk");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-overview.instances: ok");
