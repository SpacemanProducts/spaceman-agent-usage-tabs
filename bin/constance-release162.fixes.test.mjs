// Fixes made while checking 1.62.0, each driven through the real command or
// function, in a mktemp fake home with fake CLIs. Never the real home or keyring.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "constance.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-162-fixes-"));
const home = path.join(root, "home");
const bin = path.join(root, "bin");
const proj = path.join(home, "proj");
const stateBase = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
const stateDir = path.join(stateBase, "constance");
for (const d of [home, bin, proj, stateDir]) fs.mkdirSync(d, { recursive: true });
execFileSync("git", ["-C", proj, "init", "-q"]);
execFileSync("git", ["-C", proj, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]);
for (const cli of ["claude", "agy", "grok", "copilot", "devin", "codex", "cursor-agent", "kilo", "busctl"])
  fs.writeFileSync(path.join(bin, cli), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "notify-send"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
fs.writeFileSync(path.join(stateBase, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
fs.writeFileSync(path.join(stateBase, "settings.json"), JSON.stringify({ constanceFirstRunDone: true }));
const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`,
  XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"), XDG_CACHE_HOME: path.join(root, "cache") };
delete env.XDG_STATE_HOME;
for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: "utf8", timeout: 60e3 });

try {
  // A phone goal waiting for approval does not stop an idle laptop add.
  assert.equal(run("goals", "add", "--goal", "from the phone", "--dir", proj, "--source", "phone").status, 0);
  const add = run("goals", "add", "--goal", "from the laptop", "--dir", proj);
  assert.equal(add.status, 0, add.stderr);
  const goal = JSON.parse(fs.readFileSync(path.join(stateDir, "jobs.json"), "utf8")).goal;
  assert.equal(goal?.text, "from the laptop", "the laptop goal started: " + add.stdout);
  const left = JSON.parse(fs.readFileSync(path.join(stateDir, "goal-queue.json"), "utf8")).goals;
  assert.deepEqual(left.map((g) => [g.text, g.needsApproval]), [["from the phone", true]]);
  assert.equal(run("stop").status, 0);

  // Login switch on, nothing saved: say that, not "turn the switch on".
  process.env.HOME = home;
  const { judgeAll } = await import("./constance-agents.mjs");
  const { sandboxProblem } = await import("./constance-sandbox.mjs");
  const data = { generatedAt: Date.now(), agents: [{ id: "copilot", name: "Copilot", installed: true, signedIn: true, limits: [] }] };
  const judged = (keyringRun, keyringLogin) => judgeAll(data, Date.now(),
    { sandbox: (id, _k, l) => sandboxProblem(id, [], l), keyringAgents: [], keyringLogin, keyringRun, pauses: null })[0];
  const lost = judged(() => { throw new Error("no item"); }, { copilot: true });
  assert.match(lost.reason, /is on, but no saved login was found.*copilot login/);
  assert.doesNotMatch(lost.reason, /Turn on/);
  assert.ok(lost.needsSetting?.label, "still shown outside CAN'T USE");
  assert.match(judged(() => "x\n", {}).reason, /Turn on/, "switch off keeps the turn-it-on wording");
  assert.doesNotMatch(judged(() => "x\n", { copilot: true }).reason, /no saved login/);

  // A secret-tool that hangs (locked keyring) can't hang the check.
  fs.writeFileSync(path.join(bin, "secret-tool"), "#!/bin/bash\nexec sleep 30\n", { mode: 0o755 });
  process.env.PATH = env.PATH;
  const { loginReadable } = await import("./constance-keyring-login.mjs");
  const t = Date.now();
  assert.equal(loginReadable("copilot"), false);
  assert.ok(Date.now() - t < 15000, `probe gave up quickly (${Date.now() - t} ms)`);
} finally {
  run("stop");
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-release162.fixes.test.mjs ok");
