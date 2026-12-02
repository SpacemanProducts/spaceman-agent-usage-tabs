// constance-projectdir.plugin.test.mjs — the live plugin folder is never a
// Constance project dir (job 1551; the cause job 1550 found: an old goal's
// dir was ~/.config/omarchy/plugins/spaceman.agent-usage-tabs and its jobs
// merged into the live plugin). Three backstops are driven through the real
// code paths on a fake HOME under a makeScratchDir root:
//
//   (a) `start` and `goals add` run resolveDir() in bin/constance.mjs as a
//       child process: the plugin folder is refused with a plain reason,
//       an ordinary git repo is accepted;
//   (b) startSpareGoal() skips a goal whose dir is the plugin folder;
//   (c) the landing backstop in bin/constance-landing.mjs: mergeAccepted()
//       and runSelfMerge() refuse a finished job whose dir is the plugin
//       folder — the job is marked "conflict" for the owner and nothing is
//       merged — while the same job shape on an ordinary repo merges for
//       real.
//
// Everything lives under the scratch root (a fake HOME with XDG_STATE_HOME
// unset, so all Constance state lands inside it) and is removed afterwards.
// Run: node bin/constance-projectdir.plugin.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeScratchDir, insidePluginsDir } from "./scratch-root.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;

const scratch = makeScratchDir("constance-plugindir-");
assert.ok(scratch, "no writable scratch dir");
assert.equal(insidePluginsDir(scratch), false, "scratch root must not look like a plugins dir");

const fakeHome = path.join(scratch, "home");
const pluginDir = path.join(fakeHome, ".config", "omarchy", "plugins", "x");
const repo = path.join(scratch, "repo");
for (const d of [pluginDir, repo]) fs.mkdirSync(d, { recursive: true });
assert.equal(insidePluginsDir(pluginDir), true, "the fake plugin dir must be recognized");
assert.equal(insidePluginsDir(repo), false, "the ordinary repo must not be refused");

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "constance-test", GIT_AUTHOR_EMAIL: "constance-test@example.invalid",
  GIT_COMMITTER_NAME: "constance-test", GIT_COMMITTER_EMAIL: "constance-test@example.invalid",
};
const git = (cwd, ...a) => {
  const r = spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: gitEnv });
  assert.equal(r.status, 0, `git -C ${cwd} ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
for (const d of [pluginDir, repo]) {
  git(d, "init", "-q");
  git(d, "config", "user.name", "constance-test");
  git(d, "config", "user.email", "constance-test@example.invalid");
  fs.writeFileSync(path.join(d, "a.txt"), "a\n");
  git(d, "add", "-A"); git(d, "commit", "-qm", "init");
}
const pluginHead = git(pluginDir, "rev-parse", "HEAD");

// Constance state under the fake HOME (XDG_STATE_HOME unset, per the brief),
// with practice mode on so nothing a stray path does can launch a real agent.
const stateTabs = path.join(fakeHome, ".local", "state", "omarchy", "agent-usage-tabs");
fs.mkdirSync(stateTabs, { recursive: true });
fs.writeFileSync(path.join(stateTabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
fs.writeFileSync(path.join(stateTabs, "settings.json"), JSON.stringify({ constancePractice: true }));

process.env.HOME = fakeHome;
delete process.env.XDG_STATE_HOME;
process.env.XDG_DATA_HOME = path.join(fakeHome, ".local", "share");
process.env.CONSTANCE_WORKTREES = path.join(scratch, "worktrees");
process.env.CONSTANCE_NO_NOTIFY = "1";

try {
  // ---- (a) the start/resolveDir path, through the real CLI
  const envFor = () => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_") && k !== "CONSTANCE_WORKTREES" && k !== "CONSTANCE_NO_NOTIFY") delete env[k];
    delete env.XDG_STATE_HOME;
    return env;
  };
  const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { env: envFor(), encoding: "utf8", timeout: 60e3 });

  let r = cli("start", "--dir", pluginDir, "--goal", "goal on the plugin folder");
  assert.equal(r.status, 1, `start on the plugin folder should fail: ${r.stdout}`);
  assert.match(`${r.stderr}${r.stdout}`, /live plugin/, `start refusal does not explain: ${r.stderr}${r.stdout}`);

  r = cli("goals", "add", "--dir", pluginDir, "--goal", "queued goal on the plugin folder", "--source", "phone");
  assert.equal(r.status, 1, `goals add on the plugin folder should fail: ${r.stdout}`);
  assert.match(`${r.stderr}${r.stdout}`, /live plugin/);

  // The ordinary repo passes resolveDir: --source phone queues it needing
  // approval, so nothing starts and no driver is spawned.
  r = cli("goals", "add", "--dir", repo, "--goal", "queued goal on a real repo", "--source", "phone");
  assert.equal(r.status, 0, `goals add on an ordinary repo should pass resolveDir: ${r.stderr}${r.stdout}`);
  assert.match(r.stdout, /Queued/);

  // ---- module paths (state dir is inside the fake HOME now)
  const landing = await import("./constance-landing.mjs");
  const dl = await import("./constance-driverloop.mjs");
  const { createWorktree } = await import("./constance-worktree.mjs");
  const { store } = await import("./constance-ctx.mjs");

  // ---- (b) the use-it-or-lose-it spare goal skips the plugin folder
  dl.bindDriverDeps({ recordHistory: () => {}, tellOwner: () => {}, resolveDir: (d) => d, beginGoal: () => ({ busy: false }), spawnWatcher: () => {}, sweep: () => {}, releaseHeld: () => {}, fillSlots: () => {}, renderHandoffNow: () => {}, remoteFile: () => {} });
  assert.equal(dl.startSpareGoal({ id: "g-old", dir: pluginDir }), false, "a spare goal must not start on the plugin folder");

  // ---- (c) the landing refusal: finished jobs saved with the plugin dir
  // never merge; the same shape on an ordinary repo merges for real.
  const { worktree: wt902, branch: br902 } = createWorktree(repo, 902);
  fs.writeFileSync(path.join(wt902, "job902.txt"), "work\n");
  git(wt902, "add", "-A"); git(wt902, "commit", "-qm", "job 902 work");

  const jobs = [
    { id: 900, agent: "devin", worker: "devin", status: "finished", dir: pluginDir, files: ["a.txt"], worktree: path.join(scratch, "wt-900"), branch: "constance/job-900", summary: "old goal job" },
    { id: 901, agent: "devin", worker: "devin", status: "finished", selfMerging: true, guardChecked: true, dir: pluginDir, files: ["a.txt"], worktree: path.join(scratch, "wt-901"), branch: "constance/job-901", summary: "old goal self-merge" },
    { id: 902, agent: "devin", worker: "devin", status: "finished", dir: repo, files: ["job902.txt"], worktree: wt902, branch: br902, summary: "ordinary job" },
  ];
  store.update((s) => { s.jobs = jobs; s.next = 903; });
  const saved = (id) => JSON.parse(fs.readFileSync(path.join(store.dir, "jobs.json"), "utf8")).jobs.find((j) => j.id === id);

  // Accept path: refused, marked conflict for the owner, plugin repo untouched.
  const m = landing.mergeAccepted(jobs[0]);
  assert.equal(m.ok, false, "mergeAccepted must refuse a job whose dir is the plugin folder");
  assert.match(String(m.output || ""), /live plugin/);
  const j900 = saved(900);
  assert.equal(j900.status, "conflict", "the refused job must be marked for the owner");
  assert.match(String(j900.mergeError || ""), /live plugin/);
  assert.equal(git(pluginDir, "rev-parse", "HEAD"), pluginHead, "the plugin repo's HEAD moved");

  // Self-merge path: same refusal inside runSelfMerge.
  await landing.runSelfMerge(901);
  const j901 = saved(901);
  assert.equal(j901.status, "conflict", "runSelfMerge must mark the plugin-dir job for the owner");
  assert.match(String(j901.mergeError || ""), /live plugin/);
  assert.equal(j901.selfMerging, undefined, "selfMerging was not cleared");
  assert.equal(git(pluginDir, "rev-parse", "HEAD"), pluginHead, "the plugin repo's HEAD moved");

  // Ordinary repo: the same call merges for real — the refusal never fires.
  const m902 = landing.mergeAccepted(jobs[2]);
  assert.equal(m902.ok, true, `ordinary repo merge failed: ${m902.output || ""}`);
  assert.ok(fs.existsSync(path.join(repo, "job902.txt")), "the ordinary merge did not land");
  assert.ok(saved(902).mergedAt, "the ordinary job was not recorded as merged");

  // The spare-goal note landed in the log.
  const logText = fs.readFileSync(path.join(store.dir, "log.jsonl"), "utf8");
  assert.match(logText, /live plugin folder/, "startSpareGoal's skip was not logged");
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log("constance-projectdir.plugin: ok");
