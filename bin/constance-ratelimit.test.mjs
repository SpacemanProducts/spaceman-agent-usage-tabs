// Item 3 (1.67): an agent that keeps answering 429 shows ONE calm line per agent
// ("Kilo Code is rate limited, retrying later.") instead of one refusal line per
// job, and gets no new jobs until its retry time. End to end in a scratch state
// dir with a mktemp fake HOME: two Kilo jobs die on a 429, one Devin job on a
// paywall; the real `constance jobs` sweep marks them refused and pauses the
// agents; `constance status` (the board) and `constance agents` (judge) and
// `constance delegate` are read back.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeScratchDir } from "./scratch-root.mjs";
import { pauseAgent, rateLimitLines, pauseLine } from "./constance-pauses.mjs";
import { pauseNote, jobStatus } from "./constance-board.mjs";

const CLI = new URL("./constance.mjs", import.meta.url).pathname;
const root = makeScratchDir("constance-ratelimit-");
process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

// ---- pure pieces first
{
  const dir = path.join(root, "pure");
  const NOW = Date.UTC(2026, 11, 5, 12);
  const names = (id) => ({ kilo: "Kilo Code" })[id] || "";
  assert.deepEqual(rateLimitLines(dir, names, NOW), [], "no pauses: no lines");
  pauseAgent(dir, "kilo", { reason: "The agent was rate limited", kind: "rate-limit", until: NOW + 10 * 60e3, now: NOW });
  pauseAgent(dir, "kilo", { reason: "The agent was rate limited", kind: "rate-limit", until: NOW + 20 * 60e3, now: NOW + 60e3 });
  assert.deepEqual(rateLimitLines(dir, names, NOW + 2 * 60e3), ["Kilo Code is rate limited, retrying later."], "a 429 again and again is still one line");
  assert.equal(pauseLine(dir, NOW + 2 * 60e3), "", "the generic pause sentence leaves a rate limit out");
  pauseAgent(dir, "devin", { reason: "The agent's usage quota or limit is exhausted", kind: "quota", until: NOW + 30 * 60e3, now: NOW });
  pauseAgent(dir, "grok", { reason: "throttled", kind: "rate-limit", until: NOW + 5 * 60e3, now: NOW });
  const note = pauseNote(dir, NOW + 2 * 60e3, names);
  assert.match(note, /^Grok is rate limited, retrying later\. Kilo Code is rate limited, retrying later\. Devin paused: said The agent's usage quota/, note);
  assert.equal((note.match(/rate limited, retrying later/g) || []).length, 2, "one line per agent");
  // Past its retry time the line goes away.
  assert.deepEqual(rateLimitLines(dir, names, NOW + 21 * 60e3), [], "expired: silence");
  // An old pause without a kind (written before 1.67) reads as an ordinary pause.
  fs.writeFileSync(path.join(dir, "agent-pauses.json"), JSON.stringify({ kilo: { reason: "rate limited (429)", at: NOW, until: NOW + 60e3 } }));
  assert.deepEqual(rateLimitLines(dir, names, NOW), []);
  assert.match(pauseLine(dir, NOW), /^Kilo paused: said rate limited \(429\)/);
  // Cards: a rate-limited refusal says just "refused"; other walls keep their reason.
  assert.equal(jobStatus({ status: "refused", refusal: { kind: "rate-limit", reason: "The agent was rate limited" } }), "refused");
  assert.equal(jobStatus({ status: "refused", refusal: { kind: "quota", reason: "quota gone" } }), "refused: quota gone");
  assert.equal(jobStatus({ status: "running" }), "running");
}

// ---- end to end through the real commands
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ratelimit-home-")), state = path.join(root, "state");
process.on("exit", () => { try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch {} });
const tabs = path.join(state, "omarchy/agent-usage-tabs");
const storeDir = path.join(tabs, "constance");
const proj = path.join(root, "proj"), tmp = path.join(root, "tmp"), logs = path.join(root, "logs");
for (const d of [tabs, storeDir, proj, tmp, logs, path.join(proj, ".constance"), path.join(fakeHome, ".local", "bin")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [{ id: "kilo", name: "Kilo Code", installed: true }, { id: "devin", name: "Devin", installed: true }] }));
// Practice on: even if a handoff slipped through, nothing would launch.
fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: true }));
const proc = path.join(root, "proc"); fs.mkdirSync(proc);
fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

const deadPid = spawnSync("true").pid || 999999;
const writeLog = (name, text) => { const f = path.join(logs, name); fs.writeFileSync(f, text); return f; };
const base = { status: "running", dir: proj, files: [], task: "rate limit check", startedAt: Date.now() - 60e3, pid: deadPid, goal: "g9" };
const k429 = '{"type":"error","error":{"name":"APIError","data":{"message":"429 Too Many Requests: rate limited, try again in 20 minutes"}}}\n';
const jobs = [
  { ...base, id: 1, agent: "kilo", worker: "Kilo Code 1", copy: 1, files: ["a.mjs"], log: writeLog("k1.log", k429) },
  { ...base, id: 2, agent: "kilo", worker: "Kilo Code 2", copy: 2, files: ["b.mjs"], log: writeLog("k2.log", "Working.\n" + k429) },
  { ...base, id: 3, agent: "devin", files: ["c.mjs"], log: writeLog("d.log", "Error: Upgrade to Pro to continue using this model.\n") },
];
const goal = { id: "g9", text: "1. one\n2. two", items: ["one", "two"], dir: proj, status: "running", startedAt: Date.now() - 120e3, started: true };
fs.writeFileSync(path.join(storeDir, "jobs.json"), JSON.stringify({ goal, jobs, next: 4, guards: {} }, null, 2) + "\n");

const env = { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, XDG_DATA_HOME: path.join(fakeHome, ".local", "share"), TMPDIR: tmp, CONSTANCE_PROC: proc, PATH: `${path.join(fakeHome, ".local", "bin")}:${process.env.PATH || ""}` };
delete env.CONSTANCE_INSTANCE;
const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8", cwd: proj });

const r = run("jobs");
assert.equal(r.status, 0, `constance jobs failed: ${r.stderr}`);
const after = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
for (const id of [1, 2]) {
  const j = after.find((x) => x.id === id);
  assert.equal(j.status, "refused", `kilo job ${id} refused`);
  assert.equal(j.refusal?.kind, "rate-limit");
}
const pauses = JSON.parse(fs.readFileSync(path.join(storeDir, "agent-pauses.json"), "utf8"));
assert.equal(pauses.kilo.kind, "rate-limit", "the pause remembers it was a rate limit");
assert.ok(pauses.kilo.until > Date.now() + 15 * 60e3, "paused until the stated retry time (20 minutes)");
assert.equal(pauses.devin.kind, "refusal");

// The board: one calm Kilo line, no per-job refusal reason on Kilo's cards.
const st = run("status");
assert.equal(st.status, 0, st.stderr);
const board = JSON.parse(st.stdout).board;
assert.ok(board, "status carries the board");
assert.equal((board.now.match(/Kilo Code is rate limited, retrying later\./g) || []).length, 1, `one Kilo line on the Now line: ${board.now}`);
assert.doesNotMatch(board.now, /Kilo paused/, "no generic pause sentence for Kilo");
const kiloCards = board.cards.filter((c) => c.agent === "kilo");
assert.equal(kiloCards.length, 2);
for (const c of kiloCards) assert.equal(c.status, "refused", "a rate-limited card has no refusal reason of its own");
assert.match(board.cards.find((c) => c.agent === "devin").status, /^refused: .*plan upgrade/, "other walls keep theirs");

// No new jobs for Kilo until its retry time: judge skips it and delegate refuses it.
const ag = run("agents");
assert.match(ag.stdout, /skip\s+kilo\s+paused: The agent was rate limited/, ag.stdout);
const d = run("delegate", "--agent", "kilo", "--files", "z.mjs", "--item", "1", "--title", "trying kilo", "--task", "touch z.mjs");
assert.notEqual(d.status, 0, "delegate to a rate-limited agent is refused");
assert.match(d.stderr + d.stdout, /kilo is not available: paused/, d.stderr + d.stdout);
const now = JSON.parse(fs.readFileSync(path.join(storeDir, "jobs.json"), "utf8")).jobs;
assert.equal(now.length, 3, "no job was created");

console.log("constance-ratelimit: all ok");
