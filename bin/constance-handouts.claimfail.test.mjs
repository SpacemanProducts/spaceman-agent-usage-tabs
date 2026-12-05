// constance-handouts.claimfail.test.mjs — a project-folder job (no worktree of
// its own) is refused when a LIVE sibling Constance instance holds the repo
// claim: launchJob()'s claimRepo check (constance-handouts.mjs) marks the job
// "stopped" with a "(not launched: ...)" summary, logs one "note" line naming
// the claiming instance, and throws before anything is spawned. A folder that
// is no git repo has no repo key, so the same check lets it launch normally.
// The fake `devin` bin (first on PATH, also visible inside the sandbox via the
// read-only ~/.local/bin bind) drops a spawned.marker in its working folder —
// its absence proves nothing ran. Runs against mktemp dirs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// constance-ctx reads HOME/XDG_STATE_HOME when it is imported, so the fake
// world exists before the module under test loads (dynamic import below).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-claimfail-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");
const state = path.join(root, "state"), home = path.join(root, "home");
const proj = path.join(root, "proj"), projPlain = path.join(root, "proj-plain");
const tmp = path.join(root, "tmp");
const tabs = path.join(state, "omarchy/agent-usage-tabs");
// Instance A's state dir is <tabs>/constance (what openStore made); -b is a
// sibling on disk, which is what turns the repo-claim check on.
const dirA = path.join(tabs, "constance"), dirB = `${dirA}-b`;
const bin = path.join(home, ".local", "bin");
for (const d of [home, proj, projPlain, tmp, bin, dirB]) fs.mkdirSync(d, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.TMPDIR = tmp;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
delete process.env.CONSTANCE_INSTANCE; // this test is instance A (claimRepo("A", ...))

// A real git repo for the claimed project; a plain folder for the
// launches-normally case (repoKey finds nothing to claim there).
execFileSync("git", ["init", "-q"], { cwd: proj });
execFileSync("git", ["-C", proj, "config", "user.email", "t@t"]);
execFileSync("git", ["-C", proj, "config", "user.name", "t"]);
fs.writeFileSync(path.join(proj, "a.txt"), "a\n");
execFileSync("git", ["-C", proj, "add", "a.txt"]);
execFileSync("git", ["-C", proj, "commit", "-qm", "init"]);

// The fake agent: marker its cwd so the test can see it ever ran. It lives in
// the fake home's .local/bin — ENV puts that first on PATH, and the sandbox
// ro-binds it back inside.
fs.writeFileSync(path.join(bin, "devin"), `#!/bin/bash\ntouch "$(pwd)/spawned.marker" 2>/dev/null || true\nexit 0\n`, { mode: 0o755 });

// Practice mode OFF so handOut really launches; devin judges available (fresh
// reading, every meter under the red line, still inside its free window).
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true,
}));
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
  { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
] }));
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
}));

const spawned = (dir) => fs.existsSync(path.join(dir, "spawned.marker"));
const notes = () => {
  try { return fs.readFileSync(path.join(dirA, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
};

try {
  const H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  const { claimRepo, sharedDir } = await import("./constance-instances.mjs");

  // A live sibling (B) holds the claim on the git repo; its pid is this live
  // process, so the claim reads as held, not stale.
  claimRepo("B", proj, sharedDir(dirA));

  // ---- part 1: the claimed repo refuses a non-copy job -------------------
  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; s.next = 10; });
  assert.throws(() => H.handOut({ agent: "devin", task: "claimed repo job", files: [] }),
    /repo is claimed by instance B/, "handOut surfaces the claim refusal");

  const job1 = store.read().jobs.find((j) => j.task === "claimed repo job");
  assert.ok(job1, "the refused job is still recorded");
  assert.equal(job1.status, "stopped", "a refused launch marks the job stopped");
  assert.ok(job1.summary?.startsWith("(not launched:"), `summary starts "(not launched:", got ${job1.summary}`);
  assert.match(job1.summary, /instance B/, "the summary names the claiming instance");
  assert.equal(job1.pid, undefined, "no process was ever attached to the job");

  const launchNotes = notes().filter((n) => n.kind === "note" && /not launched/.test(n.text || ""));
  assert.equal(launchNotes.length, 1, "exactly one 'note' log line for the refusal");
  assert.match(launchNotes[0].text, /instance B/, "the note names the claiming instance");
  assert.equal(launchNotes[0].job, job1.id, "the note is about this job");

  assert.equal(spawned(proj), false, "the fake agent never ran: no spawned.marker in the repo");

  // ---- part 2: a folder that is no git repo launches normally ------------
  store.update((s) => { s.goal.dir = projPlain; });
  const r = H.handOut({ agent: "devin", task: "plain folder job", files: [] });
  const job2 = store.read().jobs.find((j) => j.id === r.job.id);
  assert.equal(job2.status, "running", "with nothing to claim the job launches");
  assert.ok(job2.pid > 0, "a real process was spawned");

  // The sandboxed fake devin marks its cwd; give bwrap a moment to get there.
  const end = Date.now() + 15000;
  while (!spawned(projPlain) && Date.now() < end) await new Promise((res) => setTimeout(res, 100));
  assert.equal(spawned(projPlain), true, "the fake agent ran inside the plain folder");
  assert.equal(spawned(proj), false, "the claimed repo still shows no spawn");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.claimfail: tests passed");
