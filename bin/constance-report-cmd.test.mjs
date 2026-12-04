import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { reportFile } from "./constance-report.mjs";

const home = makeScratchDir("constance-report-cmd-home-");
const stateHome = makeScratchDir("constance-report-cmd-state-");
assert.ok(home, "fake HOME scratch dir");
assert.ok(stateHome, "state scratch dir");

const stateDir = path.join(stateHome, "omarchy/agent-usage-tabs/constance");
fs.mkdirSync(stateDir, { recursive: true });

const past = { id: "past-goal", status: "done", report: "short past report" };
const current = { id: "current-goal", status: "running", report: "short current report" };
fs.writeFileSync(path.join(stateDir, "jobs.json"), JSON.stringify({
  goal: current,
  jobs: [],
  next: 1,
  guards: {},
}));
fs.writeFileSync(path.join(stateDir, "history.jsonl"), `${JSON.stringify(past)}\n`);
fs.writeFileSync(reportFile(stateDir, past.id), "whole past report\n");
fs.writeFileSync(reportFile(stateDir, current.id), "whole current report\n");

const cli = fileURLToPath(new URL("./constance.mjs", import.meta.url));
const env = { ...process.env, HOME: home, XDG_STATE_HOME: stateHome };
delete env.CONSTANCE_INSTANCE;
const run = (...args) => spawnSync(process.execPath, [cli, "report", ...args], {
  env, encoding: "utf8", timeout: 30_000,
});

try {
  const pastResult = run(past.id);
  assert.equal(pastResult.status, 0, pastResult.stderr);
  assert.deepEqual(JSON.parse(pastResult.stdout), {
    id: past.id, status: past.status, report: "whole past report",
  });

  const currentResult = run();
  assert.equal(currentResult.status, 0, currentResult.stderr);
  assert.deepEqual(JSON.parse(currentResult.stdout), {
    id: current.id, status: current.status, report: "whole current report",
  });

  const unknownResult = run("unknown-goal");
  assert.notEqual(unknownResult.status, 0);
  assert.equal(unknownResult.stdout, "");
  assert.equal(unknownResult.stderr.trim().split("\n").length, 1, unknownResult.stderr);
  assert.match(unknownResult.stderr, /unknown-goal/);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(stateHome, { recursive: true, force: true });
}

console.log("constance-report-cmd: tests passed");
