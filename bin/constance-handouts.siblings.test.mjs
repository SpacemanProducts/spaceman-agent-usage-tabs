// constance-handouts.siblings.test.mjs — copy slots across Constance instances:
// copySlotsEverywhere() counts this store's copy jobs PLUS the live copies in
// every sibling instance's jobs.json (same agent, same repo dir, a copy number,
// a live session or parked 'held'); claimCopy() then skips those sibling copy
// numbers. A sibling dir that isn't there is skipped and never created, and
// with no sibling dirs at all handOut()'s copy decision runs unlocked — no
// shared dir, no pool lock file. Runs against mktemp dirs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-siblings-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
// Instance A's state dir is <tabs>/constance (what openStore made); B and C
// are its -b/-c siblings and -shared is the pool's shared dir.
const dirA = path.join(tabs, "constance"), dirB = `${dirA}-b`, dirC = `${dirA}-c`, shared = `${dirA}-shared`;
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
// A fake /proc reports low memory, so every handed copy is born "held" —
// nothing real ever launches.
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:         1048576 kB\nMemAvailable:    1048576 kB\n");
process.env.CONSTANCE_PROC = proc;

// Practice mode OFF so handOut builds real copy jobs; devin judges available
// (fresh reading, every meter under the red line, plan-quota opt-in on and
// live model list present). The goal's dir is a plain folder — a held job
// never reaches launchJob, so no git repo or worktree is ever needed.
fs.mkdirSync(tabs, { recursive: true });
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));

const lockFiles = () => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name.includes("lock")) out.push(p); walk(p); }
      else if (e.name.includes("lock")) out.push(p);
    }
  };
  try { walk(state); } catch {}
  return out;
};

try {
  const H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 100;
  });

  // --- no sibling dirs: own slots only, nothing shared on disk -----------
  let s = store.read();
  assert.equal(H.copySlotsEverywhere(s, "devin", proj).length, 0, "no jobs yet, no siblings: zero slots");
  assert.equal(H.claimCopy(s, "devin", proj, 10), 1, "first copy number is free");

  const r1 = H.handOut({ agent: "devin", task: "phase one", files: ["p1.txt"] });
  assert.equal(r1.job.status, "held", "low memory holds the copy; nothing launches");
  assert.equal(r1.job.copy, 1);
  assert.equal(fs.existsSync(shared), false, "no sibling dirs: the shared dir is never created");
  assert.equal(fs.existsSync(dirB), false, "instance B's dir is not created by a read");
  assert.equal(fs.existsSync(dirC), false, "instance C's dir is not created by a read");
  assert.deepEqual(lockFiles(), [], "no lock file anywhere in the state tree");

  // --- B's state dir appears with its own jobs.json ----------------------
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirB, "jobs.json"), JSON.stringify({
    goal: { id: "gb", dir: "/other/proj", status: "running" },
    next: 30,
    jobs: [
      // Three live Devin copies on OUR repo dir — these must all count.
      { id: 21, goal: "gb", agent: "devin", dir: proj, copy: 2, status: "running", files: ["s1.txt"], startedAt: Date.now() },
      { id: 22, goal: "gb", agent: "devin", dir: proj, copy: 3, status: "running", files: ["s2.txt"], startedAt: Date.now() },
      { id: 23, goal: "gb", agent: "devin", dir: proj, copy: 5, status: "waiting", files: ["s3.txt"], startedAt: Date.now() },
      // None of these count: finished frees its slot, another repo is another
      // dir's problem, another agent is another agent's problem.
      { id: 24, goal: "gb", agent: "devin", dir: proj, copy: 6, status: "finished", files: ["s4.txt"], finishedAt: Date.now() },
      { id: 25, goal: "gb", agent: "devin", dir: "/other/proj", copy: 7, status: "running", files: ["s5.txt"], startedAt: Date.now() },
      { id: 26, goal: "gb", agent: "grok", dir: proj, copy: 1, status: "running", files: ["s6.txt"], startedAt: Date.now() },
    ],
  }));

  // copySlotsEverywhere: this store's held copy (1) + B's three live ones.
  s = store.read();
  const slots = H.copySlotsEverywhere(s, "devin", proj);
  assert.deepEqual(slots.map((j) => j.copy).sort((a, b) => a - b), [1, 2, 3, 5],
    "own held copy plus the 3 live sibling copies; finished/other-repo/other-agent excluded");
  assert.equal(H.copySlotsEverywhere(s, "devin", "/other/proj").length, 1, "the other repo's copy counts under its own dir");
  assert.equal(H.copySlotsEverywhere(s, "grok", proj).length, 1, "the other agent's copy counts under its own agent");

  // claimCopy skips every number a sibling holds.
  assert.equal(H.claimCopy(s, "devin", proj, 10), 4, "lowest free number after own 1 and siblings 2,3,5");
  assert.equal(H.claimCopy(s, "devin", proj, 10, 2), 4, "a preferred number a sibling holds is skipped");
  assert.equal(H.claimCopy(s, "devin", proj, 10, 6), 6, "a finished sibling's number is free again");
  assert.equal(H.claimCopy(s, "devin", proj, 3), 0, "copies 1-3 all held across instances: at the cap");

  // The locked path: with a sibling dir present handOut decides under the
  // pool lock — the shared dir appears, the lock dir is gone afterwards, and
  // the still-missing C dir stays missing.
  const r2 = H.handOut({ agent: "devin", task: "phase two", files: ["p2.txt"] });
  assert.equal(r2.job.status, "held");
  assert.equal(r2.job.copy, 4, "the real handout also skips the sibling copy numbers");
  assert.equal(fs.existsSync(shared), true, "a sibling exists: the shared dir was created for the pool lock");
  assert.equal(fs.existsSync(path.join(shared, "devin-pool.json.lock")), false, "the pool lock is released afterwards");
  assert.equal(fs.existsSync(dirC), false, "instance C's missing dir is skipped and never created");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.siblings: tests passed");
