// constance-statusspeed.test.mjs — job 1582's two speedups, driven through the
// real `constance.mjs status --brief` command and model-catalog.mjs's cache.
// The brief must equal the old "full statusPayload trimmed to brief fields"
// output for the same seeded world, and loadCatalog() must re-read a changed
// file at once. Scratch HOME comes from makeScratchDir — never the plugin folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { loadCatalog } from "./model-catalog.mjs";

const root = makeScratchDir("constance-statusspeed-", { bases: ["/var/tmp", os.tmpdir()] });
assert.ok(root, "scratch root");

const BRIEF_IN_FLIGHT = new Set(["waiting", "running", "held"]);
// The pre-change statusBrief(): statusPayload()'s fields trimmed to the brief.
function expectedBrief(p) {
  const jobs = [], closed = {};
  for (const j of p.jobs || []) {
    if (BRIEF_IN_FLIGHT.has(j.status)) {
      jobs.push({ id: j.id, agent: j.agent ?? null, item: Array.isArray(j.items) && j.items.length ? j.items : null,
        title: j.title || String(j.task || "").replace(/\s+/g, " ").trim().slice(0, 80), status: j.status });
    } else {
      const st = j.status || "?";
      closed[st] = (closed[st] || 0) + 1;
    }
  }
  const goal = p.goal && typeof p.goal === "object" ? { ...p.goal } : p.goal;
  if (goal && typeof goal === "object") delete goal.handoff;
  return { goal, checklist: p.board?.checklist ?? null, practice: p.practice === true, jobs, closed };
}

try {
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const tabs = path.join(home, ".local/state/omarchy/agent-usage-tabs");
  const stateDir = path.join(tabs, "constance");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });

  const soon = new Date(Date.now() + 5 * 3600e3).toISOString();
  fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: 0.1, resetsAt: soon }, { title: "Weekly", percent: 0.2, resetsAt: soon }] },
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
    { id: "codex", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
  ] }));
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true }));

  const GOAL = "g1582001";
  const fat = "x".repeat(400);
  const mk = (id, agent, status, extra = {}) => ({ id, agent, worker: null, goal: GOAL, status,
    title: `Job ${id}`, task: `Task ${id}. ${fat}`, items: [id % 3 + 1], files: [`src/${id}.js`], ...extra });
  const jobs = [
    mk(1, "devin", "finished", { summary: `Done 1. ${fat}`, finishedAt: Date.now() - 9000 }),
    mk(2, "codex", "finished", { summary: `Done 2. ${fat}`, finishedAt: Date.now() - 8000 }),
    mk(3, "devin", "accepted", { summary: `Done 3. ${fat}`, finishedAt: Date.now() - 7000 }),
    mk(4, "codex", "sent back", { summary: `Done 4. ${fat}`, finishedAt: Date.now() - 6000 }),
    mk(5, "devin", "stopped", { finishedAt: Date.now() - 5000 }),
    mk(6, "codex", "conflict", { finishedAt: Date.now() - 4000 }),
    mk(7, "devin", "failed", { finishedAt: Date.now() - 3000 }),
    mk(8, "codex", "refused", { finishedAt: Date.now() - 2000 }),
    mk(9, "devin", "waiting"),
    mk(10, "codex", "held", { title: "", task: `A held job whose title falls back to the task. ${fat}` }),
  ];
  jobs[0].prompt = "prompt stays out of the brief";
  jobs[0].guardBefore = { dirty: ["src/1.js"] };
  fs.writeFileSync(path.join(stateDir, "jobs.json"), JSON.stringify({
    goal: { id: GOAL, text: "1. Fix the widget\n2. Write tests\n3. Polish docs", dir: project,
      items: ["Fix the widget", "Write tests", "Polish docs"], status: "running", startedAt: Date.now() - 3600e3,
      handoff: { steps: [{ n: 1 }], sha: "abc" }, checked: { 2: "done by Constance" } },
    jobs, next: 11, guards: {},
  }));

  const constance = fileURLToPath(new URL("./constance.mjs", import.meta.url));
  const env = { ...process.env, HOME: home };
  delete env.XDG_STATE_HOME;
  delete env.XDG_DATA_HOME;
  const run = (args) => {
    const r = spawnSync(process.execPath, [constance, ...args], { env, encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, `${args.join(" ")} exited ${r.status}: ${r.stderr.slice(-800)}`);
    return JSON.parse(r.stdout);
  };

  const brief = run(["status", "--brief"]);
  const full = run(["status"]);
  assert.deepEqual(brief, expectedBrief(full), "status --brief must equal the old trimmed full payload");
  assert.equal(brief.closed.finished, 2);
  assert.equal(brief.closed.accepted, 1);
  assert.deepEqual(brief.jobs.map((j) => j.status).sort(), ["held", "waiting"]);
  assert.ok(!("handoff" in (brief.goal || {})), "brief still drops goal.handoff");

  // model-catalog.mjs: unchanged file is served from the mtime+size cache; a
  // changed file is re-read on the very next call.
  const catalogFile = path.join(root, "model-catalog.json");
  fs.writeFileSync(catalogFile, JSON.stringify({ agents: { a: { models: [{ name: "One" }] } } }));
  const first = loadCatalog(catalogFile);
  assert.equal(first.agents.a.models[0].name, "One");
  assert.equal(loadCatalog(catalogFile), first, "unchanged catalog comes from the cache");
  fs.writeFileSync(catalogFile, JSON.stringify({ agents: { a: { models: [{ name: "Two" }], note: "changed" } } }));
  const second = loadCatalog(catalogFile);
  assert.equal(second.agents.a.models[0].name, "Two", "changed catalog is re-read at once");
  assert.notEqual(second, first);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-statusspeed: tests passed");
