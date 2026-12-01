// Wiring check for job 1516: sweep() must hand every finished job's log tail
// to refreshModels() (bin/refresh-models.mjs), so a worker run whose output
// says the agent rejected its model forces a live-list refetch instead of
// waiting out the 6-hour cache.
//
// End to end through the real command path: `node constance.mjs jobs` runs
// the real sweep() against a fake state dir/home. The job is a running
// antigravity job whose done file exists (the sweep finishes it) and whose
// log says the model was rejected; a fake `agy` on PATH counts how often the
// live list is fetched. Without the wiring the sweep still finishes the job
// but `agy models` never runs — the count stays 0 and this test fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
// Same scratch-root rule as constance-donefile.test.mjs: /var/tmp first so the
// fake home's .local/bin (where the fake agy lives) stays visible everywhere.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "refresh-wire-")); break; } catch {}
}
assert.ok(root, "scratch root");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const fakeHome = path.join(root, "home");
const bin = path.join(fakeHome, ".local", "bin");
const state = path.join(root, "state");
const tabs = path.join(state, "omarchy", "agent-usage-tabs");
const storeDir = path.join(tabs, "constance");
const repo = path.join(root, "repo");
const tmp = path.join(root, "tmp");
for (const d of [bin, storeDir, repo, tmp]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(repo, ".constance"), { recursive: true });

// The finished job: a running antigravity job with a parseable done file, so
// the sweep marks it finished on the first pass. files is empty so
// commitForJob returns before touching git; no guardBefore/worktree/branch/
// copy, so the guard, self-merge and auto-retry all skip it — the only thing
// under test is the model refresh.
fs.writeFileSync(path.join(repo, ".constance", "done-1.json"),
  JSON.stringify({ summary: "wrote the report", commit: "", files: [] }));

// The job log: ordinary worker output, then the rejection line refreshModels
// keys on, then the agy result object judgeResult() needs last (status
// "success" at exit 0 keeps agyJudgeFail from failing the job; the rejection
// line sits outside the JSON so it never counts as the result's own text).
const jobLog = path.join(root, "job-1.log");
fs.writeFileSync(jobLog, [
  "agy run started on the task",
  'Error: unknown model "gemini-3.8-flash-high"',
  "falling back to the default model",
  '{"status":"success","text":"all done","usage":{"input_tokens":120,"output_tokens":30}}',
  "",
].join("\n"));

fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({
  goal: null, next: 2, guards: {},
  jobs: [{
    id: 1, agent: "antigravity", status: "running", worker: "agy",
    task: "write the report", files: [], dir: repo, log: jobLog,
    startedAt: Date.now() - 60e3,
  }],
}));

// A fresh cached list: only the rejection report can make the refetch due.
fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
  antigravity: { at: Date.now(), models: [{ id: "gemini-old", name: "Gemini Old" }] },
}));

// Fake `agy`: counts every `agy models`-style invocation and prints a list the
// agy parser reads (id<TAB>name per line).
const countFile = path.join(root, "agy-count");
fs.writeFileSync(path.join(bin, "agy"),
  `#!/bin/sh\necho ran >> ${JSON.stringify(countFile)}\nprintf 'gemini-new\\tGemini New\\nclaude-new\\tClaude New\\n'\n`,
  { mode: 0o755 });

const env = {
  ...process.env,
  HOME: fakeHome,
  XDG_STATE_HOME: state,
  XDG_DATA_HOME: path.join(fakeHome, ".local", "share"),
  PATH: `${bin}${path.delimiter}${process.env.PATH || ""}`,
  TMPDIR: tmp,
};

const r = spawnSync("node", [CLI, "jobs"], { env, encoding: "utf8" });
assert.equal(r.status, 0, `constance jobs failed: ${r.stderr || r.stdout}`);

// The sweep still did its job: the run finished with the done file's summary.
const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8"));
const j = after.jobs.find((k) => k.id === 1);
assert.ok(j, "job 1 still exists");
assert.equal(j.status, "finished", "sweep finished the job");
assert.match(j.summary || "", /wrote the report/);

// The wiring: the rejection in the log tail forced a live-list refetch — the
// fake agy really ran and the cache now holds its list, not the seeded one.
const runs = fs.existsSync(countFile) ? fs.readFileSync(countFile, "utf8").trim().split("\n").length : 0;
assert.equal(runs, 1, "agy models ran exactly once for the finished job");
const cache = JSON.parse(fs.readFileSync(path.join(tabs, "live-models.json"), "utf8"));
assert.deepEqual(cache.antigravity.models.map((m) => m.id), ["gemini-new", "claude-new"],
  "live-models.json holds the refetched list");

fs.rmSync(root, { recursive: true, force: true });
console.log("refresh-models.wire.test.mjs: ok");
