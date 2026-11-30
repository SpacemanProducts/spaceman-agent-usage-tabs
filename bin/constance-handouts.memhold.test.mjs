// constance-handouts.memhold.test.mjs — read-only jobs (files: []) wait for
// memory room like copies do: handOut() on a low-memory machine is born
// "held" with the low-memory reason, and releaseHeld() starts it by itself
// once /proc/meminfo shows room again — here through a fake agent CLI on
// PATH, so nothing real launches. A held job whose agent stops being
// available stays held, with the availability reason. Fake HOME, fake
// CONSTANCE_PROC and the fake bin all live in a mktemp dir, never the repo.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Scratch under /var/tmp (the worktree area), else /run, else the tmp dir —
// the same chain as constance-handouts.test.mjs. /var/tmp stays visible
// read-only inside a worker's bubblewrap sandbox, so the fake CLIs below are
// found there; a root under /tmp would be shadowed by the job's own tmp bind.
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-memhold-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home"), proj = path.join(root, "proj"), bin = path.join(root, "bin");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const proc = path.join(root, "proc");
fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(proc, { recursive: true });

// The fake /proc: loadavg plus a meminfo the test rewrites between readings.
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
const setMem = (availKb) => fs.writeFileSync(path.join(proc, "meminfo"),
  `MemTotal:       33554432 kB\nMemFree:        ${availKb} kB\nMemAvailable:   ${availKb} kB\n`);
setMem(1048576); // 1 GiB available of 32 GiB: under the 3.2 GiB floor

process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.PATH = `${bin}:${process.env.PATH || ""}`;
process.env.CONSTANCE_PROC = proc;
process.env.CONSTANCE_RAMP_GAP_MS = "0";

// Fake agent CLIs: they exit at once, so a released job "launches" into
// nothing — the real grok/codex on PATH is never reached (the fake bin is
// first, and inside the sandbox / is bound read-only with this bin visible).
for (const cli of ["grok", "codex"]) {
  fs.writeFileSync(path.join(bin, cli), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

// Practice OFF and the first-run card confirmed, or handOut refuses before
// the memory check ever runs.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));
const GIB = 1024 * 1024; // kB
const writeData = (codexSignedIn = true) => fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  { id: "codex", installed: true, signedIn: codexSignedIn, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
writeData();

// A real git repo for the project folder (briefFor, info/exclude, the guard).
execFileSync("git", ["init", "-q"], { cwd: proj });
execFileSync("git", ["-C", proj, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj, "a.txt"), "a\n");
execFileSync("git", ["-C", proj, "add", "a.txt"]);
execFileSync("git", ["-C", proj, "commit", "-qm", "init"]);

try {
  const { handOut, releaseHeld } = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; });
  const jobOf = (id) => store.read().jobs.find((j) => j.id === id);

  // Low memory: both read-only handouts are born held, never launched.
  const g = handOut({ agent: "grok", task: "look at a.txt, change nothing", files: [] });
  const c = handOut({ agent: "codex", task: "look at a.txt, change nothing", files: [] });
  assert.equal(g.held, true, "a read-only job waits for memory room");
  assert.equal(g.job.status, "held");
  assert.match(g.job.heldReason, /low memory/, "heldReason says why: " + g.job.heldReason);
  assert.equal(c.held, true);
  assert.equal(c.job.status, "held");
  assert.match(c.job.heldReason, /low memory/);

  // Memory recovers; codex signs out. releaseHeld reads the machine fresh
  // before every start: grok's job leaves 'held' and launches (fake CLI),
  // codex's stays held with the availability reason, not the memory one.
  setMem(31457280); // 30 GiB available
  writeData(false);
  const started = releaseHeld();
  assert.equal(started.length, 1, "only the still-available agent's job starts");
  assert.equal(started[0].id, g.job.id);
  assert.equal(jobOf(g.job.id).status, "running", "the released job launched (fake grok exits at once)");
  const cj = jobOf(c.job.id);
  assert.equal(cj.status, "held", "an unavailable agent's job stays held");
  assert.match(cj.heldReason, /sign-in needed/, "heldReason now carries the availability reason: " + cj.heldReason);
  assert.doesNotMatch(cj.heldReason, /low memory/, "the stale memory reason is replaced");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.memhold: tests passed");
