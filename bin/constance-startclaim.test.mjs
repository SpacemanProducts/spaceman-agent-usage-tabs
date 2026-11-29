// constance-startclaim.test.mjs — the repo claim startGoal takes and stopAll
// releases, end to end through the real CLI (goal 1.58.1, item 2). Same
// mktemp fake-home pattern as constance-instances.wire.test.mjs: a scratch
// root holds the state dir, a fake home, a fake bin (claude sleeps, busctl
// sleeps, notify-send only logs) and one git repo; every `start`/`stop` runs
// as a child process of bin/constance.mjs.
//
//   (a) with a sibling instance's state dir on disk and instance B holding a
//       LIVE claim on the repo, `start` as A is refused and the message names
//       Constance B;
//   (b) a lone instance (no sibling state dir) starts and writes no claim;
//   (c) with siblings present, A's start records the claim and `stop`
//       releases it, so another instance can claim the repo again.
//
// B's claim in (a) is written by this test process through claimRepo() itself
// (pid = the test's own, which stays alive), so no second Constance has to
// run. Everything lives in the mktemp root and is removed afterwards.
// Run: node bin/constance-startclaim.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stateDir } from "./constance-jobs.mjs";
import { sharedDir, stateDir as instStateDir, claimRepo, releaseRepo } from "./constance-instances.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;

// Scratch root under /var/tmp first: worktrees and state dirs must be visible
// to any later sandboxed run (same rule as constance-testkit.mjs).
let root = "";
for (const base of ["/var/tmp", "/run", os.tmpdir()]) {
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-startclaim-")); break; } catch {}
}
assert.ok(root, "no writable scratch dir");

try {
  const state = path.join(root, "state"), home = path.join(root, "home");
  const worktrees = path.join(root, "worktrees"), proj = path.join(root, "proj"), bin = path.join(root, "bin");
  const tabs = path.join(state, "omarchy/agent-usage-tabs");
  for (const d of [tabs, home, worktrees, proj, bin]) fs.mkdirSync(d, { recursive: true });
  const git = (...a) => spawnSync("git", ["-C", proj, ...a], { encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  fs.writeFileSync(path.join(proj, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");

  // A fresh data.json (freshData() never runs the collector) and practice mode
  // on, so nothing the driver does can launch a real agent or pop a real
  // notification. The fake claude is her brain: it just sleeps until `stop`
  // kills it; the fake busctl is the watcher's snoop.
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true }));
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  ] }));
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "busctl"), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "notify-send"), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${root}/notified.txt"\n`, { mode: 0o755 });

  const baseDir = stateDir({ XDG_STATE_HOME: state, HOME: home });
  const shared = sharedDir(baseDir);
  const reposDir = path.join(shared, "repos");
  const claims = () => { try { return fs.readdirSync(reposDir); } catch { return []; } };

  // One child process per command. CONSTANCE_* is stripped first so nothing
  // leaks in from a parent Constance run; only the instance id differs, and
  // the fake bin leads PATH so the driver's claude/busctl/notify-send are ours.
  const envFor = (inst) => {
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(home, ".local/share"), PATH: `${bin}:${process.env.PATH || ""}` };
    for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
    env.CONSTANCE_WORKTREES = worktrees;
    env.CONSTANCE_NO_NOTIFY = "1";
    if (inst) env.CONSTANCE_INSTANCE = inst;
    return env;
  };
  const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { env: envFor(), encoding: "utf8", timeout: 60e3 });

  // (b) first, while the instance is alone: no sibling state dir exists, so
  // startGoal's siblingsExist() is false and the claim path is never taken.
  let r = cli("start", "--dir", proj, "--goal", "lone instance goal");
  assert.equal(r.status, 0, `lone start failed: ${r.stderr}${r.stdout}`);
  assert.match(r.stdout, /Constance is on it/);
  assert.deepEqual(claims(), [], "a lone instance wrote a repo claim");
  r = cli("stop");
  assert.equal(r.status, 0, `stop failed: ${r.stderr}${r.stdout}`);
  assert.deepEqual(claims(), [], "a claim appeared after stop");

  // (a) sibling B's state dir on disk makes this a shared world; B holds a
  // live claim on the repo (recorded under this test's pid, which stays
  // alive), so A's start on the same repo must be refused, naming Constance B.
  fs.mkdirSync(instStateDir("B", baseDir), { recursive: true });
  const held = claimRepo("B", proj, shared, { pid: process.pid });
  assert.ok(held.repo, "test setup: B's claim was not recorded");
  r = cli("start", "--dir", proj, "--goal", "goal on a repo B holds");
  assert.equal(r.status, 1, `start on B's repo should fail: ${r.stdout}`);
  assert.match(`${r.stderr}${r.stdout}`, /Constance B/, "the refusal does not name Constance B");
  releaseRepo("B", proj, shared, { pid: process.pid });
  assert.deepEqual(claims(), [], "B's claim was not released for the next check");

  // (c) with siblings present A's start claims the repo for itself; `stop`
  // releases it, so B (or A again) can claim the dir afterwards.
  r = cli("start", "--dir", proj, "--goal", "claimed repo goal");
  assert.equal(r.status, 0, `start with siblings failed: ${r.stderr}${r.stdout}`);
  assert.equal(claims().length, 1, "the running goal's repo claim was not recorded");
  const claim = JSON.parse(fs.readFileSync(path.join(reposDir, claims()[0]), "utf8"));
  assert.equal(claim.instance, "A", "the claim is not recorded for instance A");
  r = cli("stop");
  assert.equal(r.status, 0, `stop failed: ${r.stderr}${r.stdout}`);
  assert.deepEqual(claims(), [], "the claim survived stop");
  const again = claimRepo("B", proj, shared, { pid: process.pid });
  assert.ok(again.repo, "another instance still cannot claim the repo after stop");
  releaseRepo("B", proj, shared, { pid: process.pid });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-startclaim: ok");
