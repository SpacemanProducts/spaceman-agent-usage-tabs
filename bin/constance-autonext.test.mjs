// constance-autonext.test.mjs — autoNext() (bin/constance.mjs, reached through
// constance-landing's reviewMerged -> dep("autoNext")): after a job is
// accepted, the next agent-less ready-queue task goes to the first copy agent
// (devin, then kilo) that judge() calls available with a free copy slot —
// not automatically to the agent whose job was just accepted. When every copy
// agent is full or unavailable it falls back to the accepted job's agent, and
// a task pinned to an agent keeps that agent. Importing constance.mjs binds
// the real autoNext (its main only runs when argv[1] is constance.mjs itself);
// practice mode is on so every handoff is born finished and nothing launches.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-autonext-")); break; } catch {}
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
// line); kilo is simply absent from data.json, so judge() never offers it —
// the "unavailable copy agent" half of the fallback case. Devin's copy limit
// is 1 here, so one held copy fills every slot. Practice mode keeps every
// handoff a dry run — jobs are born finished, nothing launches.
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: true, constanceMaxCopiesByAgent: { devin: 1 }, constanceDevinPlanQuota: true,
}));

try {
  // Importing constance.mjs binds the real sweep/autoNext into
  // constance-landing (bindLandingDeps at its top level); its command dispatch
  // only runs when argv[1] is constance.mjs itself, which it isn't here.
  await import("./constance.mjs");
  const L = await import("./constance-landing.mjs");
  const { store } = await import("./constance-ctx.mjs");
  const { addTask } = await import("./constance-queue.mjs");

  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; });
  // The job about to be accepted: grok's, finished, folder job (no copy).
  store.update((s) => { s.jobs.push({ id: 1, goal: "g1", agent: "grok", repo: proj, dir: proj, files: ["j1.txt"], task: "first job", status: "finished", createdAt: Date.now(), finishedAt: Date.now() }); });

  const jobs = () => store.read().jobs;
  const byTask = (t) => jobs().find((j) => j.task === t);
  const stored = (id) => { try { return JSON.parse(fs.readFileSync(path.join(store.dir, "queue.json"), "utf8")).projects[proj].find((t) => t.id === id); } catch { return null; } };
  // reviewMerged prints its verdict through out(); capture it — the autoNext
  // sentence is part of what this test is about.
  const accept = () => {
    const j = jobs().find((x) => x.id === 1);
    const writes = [];
    const orig = process.stdout.write;
    process.stdout.write = (x) => { writes.push(String(x)); return true; };
    try { L.reviewMerged(j, "accept", "ok"); }
    finally { process.stdout.write = orig; }
    return writes.join("");
  };

  // 1. An agent-less ready task goes to devin: the first copy agent judge()
  //    calls available with a free copy slot — not to grok, whose job was
  //    just accepted.
  const t1 = addTask(proj, { task: "agent-less one", files: ["a1.txt"], goal: "g1" }, store.dir);
  const out1 = accept();
  const j1 = byTask("agent-less one");
  assert.ok(j1, "the agent-less task was handed out");
  assert.equal(j1.agent, "devin", "it went to the free copy agent, not the accepted job's grok");
  assert.equal(stored(t1.id)?.status, "handed");
  assert.match(out1, /devin/, "the review output names who got the queued task");

  // 2. A task pinned to an agent keeps it, even while devin has a free slot.
  const t2 = addTask(proj, { task: "pinned grok", files: ["b1.txt"], agent: "grok", goal: "g1" }, store.dir);
  accept();
  const j2 = byTask("pinned grok");
  assert.ok(j2, "the pinned task was handed out");
  assert.equal(j2.agent, "grok", "the pin wins over the copy-agent pick");
  assert.equal(stored(t2.id)?.status, "handed");

  // 3. Every copy agent full or unavailable: devin's one slot is held by a
  //    parked copy and kilo isn't in data.json at all, so an agent-less task
  //    falls back to the accepted job's agent (grok).
  store.update((s) => { s.jobs.push({ id: 50, goal: "g1", agent: "devin", repo: proj, dir: proj, files: ["held.txt"], copy: 1, worker: "Devin 1", status: "held", createdAt: Date.now() }); });
  const t3 = addTask(proj, { task: "all copies busy", files: ["c1.txt"], goal: "g1" }, store.dir);
  const out3 = accept();
  const j3 = byTask("all copies busy");
  assert.ok(j3, "the agent-less task was still handed out");
  assert.equal(j3.agent, "grok", "with no copy slot free it fell back to the accepted job's agent");
  assert.equal(stored(t3.id)?.status, "handed");
  assert.doesNotMatch(out3, /devin/, "devin's full slot was not used");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-autonext: tests passed");
