// A goal never ends while a job is still out: a planning step that hands out nothing (she is holding
// an item back until the running job lands) is a wait, not "no progress". Real driver, fake agents.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { CLI, root, bin, repo, tabs, env, run, status, until } = makeWorld("constance-inflight-");
env.CONSTANCE_WAIT_TICK_MS = "200";
// The first-run gate (constance-firstrun.mjs mayLaunchReal) refuses the first
// real delegate on an empty job store until settings.json says
// constanceFirstRunDone. The testkit wrote { constancePractice: false }; keep
// every existing key and add the flag.
const settingsFile = path.join(tabs, "settings.json");
fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, "utf8")), constanceFirstRunDone: true }));
const steps = () => { try { return fs.readFileSync(path.join(root, "steps.txt"), "utf8").trim().split("\n"); } catch { return []; } };

// Fake Constance: item 1 first; item 2 only once item 1 is ticked; otherwise nothing to hand out.
fs.writeFileSync(path.join(bin, "claude"), `#!/usr/bin/env node
const fs = require("node:fs"), { spawnSync } = require("node:child_process");
const C = (...a) => spawnSync("node", [${JSON.stringify(CLI)}, ...a], { encoding: "utf8" });
const prompt = process.argv.at(-1), review = prompt.startsWith("Step: review.");
fs.appendFileSync(${JSON.stringify(path.join(root, "steps.txt"))}, (review ? "review" : "plan") + "\\n");
const jobs = () => JSON.parse(C("jobs").stdout).jobs;
const has = (n) => jobs().some((j) => (j.items || []).includes(n));
if (review) {
  for (const j of jobs().filter((j) => j.status === "finished")) {
    C("review", String(j.id), "accept", "--note", "ok");
    for (const n of j.items || []) C("check", String(n), "--note", "looked");
  }
} else {
  const ticked = jobs().some((j) => (j.items || []).includes(1) && j.status === "accepted");
  const next = !has(1) ? 1 : ticked && !has(2) ? 2 : 0;
  if (next) C("delegate", "--agent", "grok", "--files", "f" + next + ".txt", "--item", String(next), "--task", "add f" + next);
}
console.log("Report: step done.");
`, { mode: 0o755 });

try {
  const r = run("start", "--goal", "1. add one\n2. add two", "--dir", repo);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(await until(() => steps().length >= 2, 60000), "two planning steps ran: " + steps());
  // The first job is held open. Long enough for the old code to burn every nudge and close the goal.
  await new Promise((done) => setTimeout(done, 12000));
  let s = status();
  assert.equal(s.goal.status, "running", "the goal stays open while its job runs: " + JSON.stringify(s.log.slice(-6)));
  assert.deepEqual(steps(), ["plan", "plan"], "no session is spent replanning while nothing moves");
  fs.writeFileSync(path.join(root, "go"), "");
  assert.ok(await until(() => status().goal.status === "done", 120000), "the goal finishes once the jobs land: " + steps());
  s = status();
  assert.equal(s.board.checklist.done, 2, "both items ticked: " + JSON.stringify(s.board.checklist));
  console.log("constance-driverloop.inflight: ok");
} finally {
  run("stop");
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
