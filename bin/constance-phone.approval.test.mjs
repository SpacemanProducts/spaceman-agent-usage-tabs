// constance-phone.approval.test.mjs — a goal added from the phone
// (`goals add --source phone`, exactly what constance-phone.mjs's addGoal runs)
// must wait for the owner's approval on the laptop. Drives the real
// `node bin/constance.mjs goals ...` commands in a mktemp fake home with
// XDG_STATE_HOME unset — never the real home, keyring or shell. Asserts, with
// practice mode off AND on, that nothing starts the goal until `goals approve`.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "constance.mjs");

// A fake world: HOME=<root>/home (XDG_STATE_HOME removed, so stateDir() lands in
// <home>/.local/state), a fake bin/ first on PATH (agent CLIs sleep, busctl
// sleeps, notify-send records — nothing real is launched or notified), a git
// project folder under the fake home, and a fresh data.json so freshData()
// never runs the collector.
function fakeWorld(practice) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-phone-approval-"));
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  const proj = path.join(home, "proj");
  const stateBase = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
  const stateDir = path.join(stateBase, "constance");
  for (const d of [home, bin, proj, stateDir]) fs.mkdirSync(d, { recursive: true });
  execFileSync("git", ["-C", proj, "init", "-q"]);
  execFileSync("git", ["-C", proj, "config", "user.email", "t@t"]);
  execFileSync("git", ["-C", proj, "config", "user.name", "t"]);
  fs.writeFileSync(path.join(proj, "a.txt"), "a\n");
  execFileSync("git", ["-C", proj, "add", "a.txt"]);
  execFileSync("git", ["-C", proj, "commit", "-qm", "init"]);
  // Agent CLIs and the bus sleep forever: a started driver stays "running" a
  // fake brain until `stop` kills it — nothing real ever launches.
  for (const cli of ["claude", "agy", "grok", "copilot", "devin", "codex", "cursor-agent", "kilo", "busctl"]) {
    fs.writeFileSync(path.join(bin, cli), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, "notify-send"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(stateBase, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
  fs.writeFileSync(path.join(stateBase, "settings.json"), JSON.stringify({ constancePractice: practice, constanceFirstRunDone: true }));
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`,
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"), XDG_CACHE_HOME: path.join(root, "cache") };
  delete env.XDG_STATE_HOME;
  for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
  return { root, home, proj, stateDir, env };
}

const run = (w, ...a) => spawnSync(process.execPath, [CLI, ...a], { env: w.env, encoding: "utf8", timeout: 60e3 });
const queue = (w) => JSON.parse(fs.readFileSync(path.join(w.stateDir, "goal-queue.json"), "utf8"));
const jobs = (w) => JSON.parse(fs.readFileSync(path.join(w.stateDir, "jobs.json"), "utf8"));
const goalStarted = (w) => { try { return jobs(w).goal; } catch { return null; } };

// One full scenario: phone add -> never starts -> approve -> starts. Runs with
// practice off and on; the only difference is the settings.json flag.
function scenario(practice) {
  const w = fakeWorld(practice);
  try {
    // The exact call constance-phone.mjs's addGoal dep makes.
    const add = run(w, "goals", "add", "--goal", "phone goal one", "--dir", w.proj, "--source", "phone");
    assert.equal(add.status, 0, `goals add --source phone failed: ${add.stderr}`);
    assert.match(add.stdout, /waiting for your approval on the laptop/, "the add says it waits for approval");

    // Queued with needsApproval, and NOTHING started: no goal record, no driver.
    const g = queue(w).goals[0];
    assert.equal(g.text, "phone goal one");
    assert.equal(g.needsApproval, true, "the phone goal is stored needsApproval");
    assert.equal(goalStarted(w), null, "no goal started by itself (practice=" + practice + ")");
    assert.ok(!fs.existsSync(path.join(w.stateDir, "driver.log")), "no driver was spawned");

    // The queue view says so in plain words.
    const list = JSON.parse(run(w, "goals").stdout);
    assert.equal(list.goals[0].waiting, "waiting for your approval on the laptop");

    // Neither the owner's own "next" nor a resume starts it.
    const nx = run(w, "goals", "next");
    assert.notEqual(nx.status, 0, "goals next refuses a goal that needs approval");
    assert.match(nx.stderr + nx.stdout, /approval on the laptop/);
    run(w, "goals", "pause");
    const rs = run(w, "goals", "resume");
    assert.equal(rs.status, 0, `goals resume failed: ${rs.stderr}`);
    assert.equal(goalStarted(w), null, "resume did not start the unapproved goal");
    assert.equal(queue(w).goals.length, 1, "the goal is still queued");

    // Approve on the laptop, then it can start.
    const ap = run(w, "goals", "approve", g.id);
    assert.equal(ap.status, 0, `goals approve failed: ${ap.stderr}`);
    assert.equal(queue(w).goals[0].needsApproval, undefined, "approval cleared the flag");
    const nx2 = run(w, "goals", "next");
    assert.equal(nx2.status, 0, `goals next after approve failed: ${nx2.stderr}`);
    assert.match(nx2.stdout, /on it: phone goal one/);
    const started = goalStarted(w);
    assert.ok(started && started.text === "phone goal one", "the approved goal started");
    assert.ok(["running", "paused"].includes(started.status), "the goal is active: " + started.status);

    // Stop everything the start spawned (driver, watcher, fake brain).
    const stop = run(w, "stop");
    assert.equal(stop.status, 0, `stop failed: ${stop.stderr}`);
  } finally {
    fs.rmSync(w.root, { recursive: true, force: true });
  }
}

scenario(false);
scenario(true);

// --goal is verbatim goal text, even when it looks like a flag: "--new" and
// "--dir" stay goal text and are never read as options (a phone goal, so
// nothing starts; removed afterwards).
{
  const w = fakeWorld(false);
  try {
    for (const text of ["--new", "--dir"]) {
      const r = run(w, "goals", "add", "--goal", text, "--dir", w.proj, "--source", "phone");
      assert.equal(r.status, 0, `goals add --goal "${text}" failed: ${r.stderr}`);
    }
    const texts = queue(w).goals.map((x) => x.text);
    assert.deepEqual(texts, ["--new", "--dir"], "flag-looking text stayed goal text");
    assert.ok(queue(w).goals.every((x) => x.dir === w.proj), "the real --dir was used, not the goal text");
    assert.ok(!fs.existsSync(path.join(w.home, "Projects", "--dir")), "no \"--dir\" project folder was made");
    assert.equal(goalStarted(w), null, "verbatim-text phone goals never started");
  } finally {
    fs.rmSync(w.root, { recursive: true, force: true });
  }
}

console.log("constance-phone.approval.test.mjs ok");
