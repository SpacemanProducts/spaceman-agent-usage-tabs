// constance-handouts.slots6.test.mjs — copy slot accounting for finished-but-
// unreviewed copies: of 10 Devin copy jobs where 4 are finished (waiting for
// review) and 6 are running, copySlots counts only the 6 — a finished job
// frees its copy slot the moment it lands — so fillSlots sees 4 free Devin
// slots (the test pins constanceMaxCopies: 10, Devin's published CAPS ceiling
// is higher) and hands out exactly 4 ready tasks. The finished jobs' files stay
// locked through review: a ready task sharing a finished job's file is
// refused by conflicts() inside handOut and stays queued. A fake /proc
// reports low memory, so every handed copy is born "held" — nothing real
// ever launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-slots6-")); break; } catch {}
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

// Devin and grok judge available (fresh reading, every meter under the red
// line). Practice mode is OFF so handOut builds real copy jobs — the low
// memory machine is what keeps them held instead of launching. Plan-quota
// opt-in and live model list are on so Devin stays available after the free
// window ended.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
// constanceMaxCopies: 10 pins Devin's copy limit at the 10 this test's job
// count assumes (CAPS.devin.copies is the owner's higher ceiling); without it
// limitOf("devin") would leave 14 free slots instead of 4.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceMaxCopies: 10, constanceDevinPlanQuota: true }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

try {
  const H = await import("./constance-handouts.mjs");
  const { store, copySlots, limitOf } = await import("./constance-ctx.mjs");
  const { addTask, pendingTasks } = await import("./constance-queue.mjs");
  const { conflicts } = await import("./constance-jobs.mjs");

  store.update((s) => {
    s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() };
    s.next = 100;
  });

  // 10 Devin copy jobs on this project: copies 1-4 finished and waiting for
  // review (unreviewed), copies 5-10 still running.
  const seeds = [];
  for (let i = 1; i <= 10; i++) {
    const finished = i <= 4;
    seeds.push({
      id: i, goal: "g1", agent: "devin", repo: proj, dir: proj,
      files: [finished ? `fin${i}.txt` : `run${i}.txt`], task: `seed ${i}`,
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
  assert.equal(slots.length, 6, "only the 6 running copies hold a slot; the 4 finished ones freed theirs");
  assert.equal(limitOf("devin") - slots.length, 4, "that leaves 4 free Devin slots");

  // --- the finished jobs' files stay locked --------------------------------
  assert.ok(conflicts(s0.jobs, proj, ["fin1.txt"]).some((j) => j.id === 1),
    "finished job 1 still claims fin1.txt through review");

  // --- fillSlots hands out the 4 free slots -------------------------------
  const pinned = [];
  for (let i = 1; i <= 5; i++) pinned.push(addTask(proj, { task: `devin task ${i}`, files: [`dt${i}.txt`], agent: "devin", goal: "g1" }, store.dir));
  // A ready task on a finished job's file: not in fillSlots' busyFiles (only
  // held/waiting/running are), so the scan picks it and handOut's conflicts()
  // is what refuses it.
  const clash = addTask(proj, { task: "conflict task", files: ["fin1.txt"], agent: "grok", goal: "g1" }, store.dir);

  H.fillSlots();

  const after = store.read();
  const handed = after.jobs.filter((j) => /^devin task \d$/.test(j.task || ""));
  assert.equal(handed.length, 4, "fillSlots hands out exactly the 4 free Devin slots");
  assert.ok(handed.every((j) => j.status === "held"), "the low-memory machine holds them; nothing launches");

  const still = pendingTasks(proj, store.dir, "g1").map((t) => t.id);
  assert.ok(still.includes(pinned[4].id), "the 5th devin task stays queued: no free slot left");
  assert.ok(still.includes(clash.id), "the task sharing a finished job's file stays queued");
  const notes = store.readLog().filter((l) => /conflict task/.test(l.text || ""));
  assert.ok(notes.some((l) => /stays queued/.test(l.text || "") && /overlap|fin1\.txt/.test(l.text || "")),
    "the file-lock refusal is logged");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.slots6: tests passed");
