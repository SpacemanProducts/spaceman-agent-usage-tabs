// constance-handouts.slotfree.test.mjs — finished-but-unreviewed copies free
// their copy slots the moment they land: of 10 Devin copy jobs where 3 are
// finished (still claiming their files through review) and 7 are running,
// copySlots counts only the 7 — 3 slots are free. A new handoff listing a
// finished job's file (a.js) is refused by conflicts() as overlapping, while
// one on a free file takes a freed copy number and is born "held" because the
// fake /proc reports low memory — nothing real ever launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-slotfree-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj0 = path.join(root, "proj");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj0, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
// A fake /proc: readable but low on memory, so copyRoom() holds every new
// copy instead of launching it (status "held", no process is ever spawned).
const proc = path.join(root, "proc");
fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:         1048576 kB\nMemAvailable:    1048576 kB\n");
process.env.CONSTANCE_PROC = proc;

// A real git repo for the project (briefFor/git checks in handOut).
execFileSync("git", ["init", "-q"], { cwd: proj0 });
execFileSync("git", ["-C", proj0, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj0, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj0, "a.txt"), "a\n");
execFileSync("git", ["-C", proj0, "add", "a.txt"]);
execFileSync("git", ["-C", proj0, "commit", "-qm", "init"]);
const proj = fs.realpathSync(proj0);

// Devin judges available (fresh reading, every meter under the red line).
// Practice mode is OFF so handOut builds real copy jobs — the low-memory
// machine is what keeps them held instead of launching. constanceMaxCopies
// pins Devin's copy limit at 10 (the live CAPS.ceiling may be higher) so the
// 10 seeded jobs still fill the pool exactly. Plan-quota opt-in and live
// model list are on so Devin stays available after the free window ended.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceMaxCopies: 10, constanceDevinPlanQuota: true }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

try {
  const H = await import("./constance-handouts.mjs");
  const { store, copySlots, limitOf } = await import("./constance-ctx.mjs");
  const { conflicts } = await import("./constance-jobs.mjs");

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 100;
  });

  // 10 Devin copy jobs on this project: copies 1-3 finished and waiting for
  // review (unreviewed, still claiming a.js/b.js/c.js), copies 4-10 running.
  const seeds = [];
  for (let i = 1; i <= 10; i++) {
    const finished = i <= 3;
    seeds.push({
      id: i, goal: "g1", agent: "devin", repo: proj, dir: proj,
      files: [finished ? ["a.js", "b.js", "c.js"][i - 1] : `run${i}.js`], task: `seed ${i}`,
      copy: i, worker: `Devin ${i}`, worktree: path.join(root, `wt-${i}`), branch: `job-${i}-b`,
      status: finished ? "finished" : "running",
      createdAt: Date.now() - 3600e3, startedAt: Date.now() - 3500e3,
      ...(finished ? { finishedAt: Date.now() - 3000e3 } : {}),
    });
  }
  store.update((s) => { s.jobs.push(...seeds); });

  // --- the slot count -----------------------------------------------------
  const s0 = store.read();
  const slots = copySlots(s0, "devin", proj);
  assert.equal(slots.length, 7, "only the 7 running copies hold a slot; the 3 finished ones freed theirs");
  assert.equal(limitOf("devin") - slots.length, 3, "that leaves 3 free Devin slots");

  // The finished jobs' files stay locked through review.
  assert.ok(conflicts(s0.jobs, proj, ["a.js"]).some((j) => j.id === 1),
    "finished job 1 still claims a.js through review");

  // --- a new task on a finished job's file is refused ---------------------
  assert.throws(
    () => H.handOut({ agent: "devin", task: "edit a.js", files: ["a.js"] }),
    /overlap job 1 .*a\.js/s,
    "a task listing a.js is refused as overlapping the finished job",
  );
  assert.equal(store.read().jobs.length, 10, "the refused handoff created no job");

  // --- a new task on a free file takes a freed slot, born held ------------
  const r = H.handOut({ agent: "devin", task: "edit free.js", files: ["free.js"] });
  assert.equal(r.held, true, "low memory holds the new copy instead of launching it");
  const job = store.read().jobs.find((j) => j.task === "edit free.js");
  assert.ok(job, "the free-file task became a job");
  assert.equal(job.status, "held");
  assert.equal(job.copy, 1, "it reuses copy number 1, freed by the finished job");
  assert.match(job.heldReason || "", /low memory/);
  assert.equal(store.read().jobs.length, 11);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.slotfree: tests passed");
