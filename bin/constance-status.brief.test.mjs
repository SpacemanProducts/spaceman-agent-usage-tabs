// `node bin/constance.mjs status --brief` (constance-statusview.statusBrief):
// the lead's slim mid-goal read. Drives the REAL command in a child process
// against a mktemp fake HOME with XDG_STATE_HOME unset, so the state dir is
// $HOME/.local/state/omarchy/agent-usage-tabs/constance — the same layout a
// real install uses. The fixture holds a running goal with 150 finished jobs
// (each carrying a fat task/summary, like a real jobs.json) plus three
// in-flight jobs; the brief must stay under 20 KB and still list the
// in-flight ones. Without the --brief code path the flag is ignored, the
// full ~100 KB+ payload prints and the size assert fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Same scratch-root order as constance-testkit.mjs: /var/tmp first, then
// os.tmpdir() — some sandboxes show the earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-status-brief-")); break; } catch {}
}
assert.ok(root, "scratch root");
const home = path.join(root, "home");
const project = path.join(root, "project");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(project, { recursive: true });

const stateDir = path.join(home, ".local/state/omarchy/agent-usage-tabs/constance");
fs.mkdirSync(stateDir, { recursive: true });

const GOAL = "g1234567";
const fat = "x".repeat(400);
const jobs = [];
for (let i = 1; i <= 150; i++) {
  jobs.push({ id: i, agent: i % 2 ? "devin" : "codex", worker: null, goal: GOAL,
    status: "finished", title: `Finished job ${i}`, task: `Do finished thing ${i}. ${fat}`,
    summary: `Done ${i}. ${fat}`, items: [1 + (i % 3)], files: ["src/a.js"], finishedAt: Date.now() - i * 1000 });
}
// A "running" job survives the sweep only while its pid is alive AND the
// process cmdline still names the agent's cli (constance-ctx alive()). The
// fake worker is a sleep whose argv[0] is the cli name.
const worker = spawn("bash", ["-c", "exec -a devin sleep 60"], { stdio: "ignore" });
const open = [
  { id: 151, agent: "devin", goal: GOAL, status: "running", pid: worker.pid, title: "Fix the widget", task: "Fix the widget rendering", items: [1], files: ["src/widget.js"] },
  { id: 152, agent: "codex", goal: GOAL, status: "waiting", title: "Write tests", task: "Write tests for the parser", items: [2] },
  { id: 153, agent: "grok", goal: GOAL, status: "held", title: "Held job", task: "Held until limits recover", items: [] },
];
jobs.push(...open);
fs.writeFileSync(path.join(stateDir, "jobs.json"), JSON.stringify({
  goal: { id: GOAL, text: "1. Fix the widget\n2. Write tests\n3. Polish docs", dir: project,
    items: ["Fix the widget", "Write tests", "Polish docs"], status: "running", startedAt: Date.now() - 3600e3 },
  jobs, next: 154, guards: {},
}));

const constance = fileURLToPath(new URL("./constance.mjs", import.meta.url));
const env = { ...process.env, HOME: home };
delete env.XDG_STATE_HOME;
const run = (args) => spawnSync(process.execPath, [constance, ...args], { env, encoding: "utf8", timeout: 120e3 });

// --brief: small, and still carries goal, checklist, practice and open jobs.
// It is also a READ: with this fake HOME holding no data.json, a brief that
// still ran sweep()'s fillSlots() pass would spawnSync bin/collect.mjs
// (~40 s, up to the 120 s spawn timeout) and write data.json before judging
// anyone. The brief must finish fast and leave data.json uncreated.
const dataJson = path.join(home, ".local/state/omarchy/agent-usage-tabs/data.json");
const t0 = Date.now();
const brief = run(["status", "--brief"]);
const briefMs = Date.now() - t0;
assert.equal(brief.status, 0, `status --brief exited ${brief.status}: ${brief.stderr.slice(-500)}`);
assert.ok(briefMs < 20 * 1000, `status --brief took ${briefMs} ms — it ran the collector (fillSlots) instead of just reading`);
assert.ok(!fs.existsSync(dataJson), "status --brief must not run collect.mjs: data.json was created");
const bytes = Buffer.byteLength(brief.stdout);
assert.ok(bytes < 20 * 1024, `brief payload is ${bytes} bytes, expected < ${20 * 1024}`);
const p = JSON.parse(brief.stdout);
assert.equal(p.goal?.id, GOAL, "brief keeps the goal");
assert.equal(p.goal?.text, "1. Fix the widget\n2. Write tests\n3. Polish docs");
assert.ok(!("handoff" in (p.goal || {})), "brief drops the goal's handoff memory");
assert.ok(p.checklist && Array.isArray(p.checklist.items), "brief keeps the checklist");
assert.equal(p.practice, false, "brief keeps the practice flag");
const ids = p.jobs.map((j) => j.id).sort((a, b) => a - b);
assert.deepEqual(ids, [151, 152, 153], "brief lists exactly the in-flight jobs");
for (const j of p.jobs) {
  for (const k of ["id", "agent", "item", "title", "status"]) assert.ok(k in j, `brief job missing ${k}`);
}
assert.equal(p.jobs.find((j) => j.id === 151).status, "running");
assert.equal(p.closed?.finished, 150, "brief counts the finished jobs instead of listing them");
assert.ok(!p.log && !p.signals && !p.board && !p.tokens, "brief drops logs and the big arrays");

// Plain `status` is untouched: same fixture, the full payload still prints.
// It still fills slots, so seed a fresh (empty) data.json first: otherwise it
// runs the real collector in this fake HOME, which can outlast the 120 s spawn timeout.
fs.mkdirSync(path.dirname(dataJson), { recursive: true });
fs.writeFileSync(dataJson, JSON.stringify({ generatedAt: Date.now(), agents: [] }));
const full = run(["status"]);
assert.equal(full.status, 0, `status exited ${full.status}: ${full.stderr.slice(-500)}`);
const fullBytes = Buffer.byteLength(full.stdout);
assert.ok(fullBytes > 20 * 1024, `full payload is only ${fullBytes} bytes — fixture too small to prove the cut`);
const fp = JSON.parse(full.stdout);
assert.equal(fp.jobs.length, 153, "full status still lists every job");
assert.ok(fp.log && fp.board && fp.tokens, "full status keeps the panel fields");

console.log(`status --brief: ${bytes} bytes vs ${fullBytes} bytes for plain status`);
worker.kill();
