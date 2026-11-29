// constance-ctx.mjs: shared state/helpers for the constance modules. It resolves
// its store under XDG_STATE_HOME at import time, so the fake HOME/state are set
// BEFORE the dynamic import — nothing here may touch the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-ctx-")); break; } catch {}
}
assert.ok(root, "scratch root");
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(fakeHome, { recursive: true }); fs.mkdirSync(state, { recursive: true });
process.env.HOME = fakeHome; process.env.XDG_STATE_HOME = state;
process.env.TMPDIR = path.join(root, "tmp"); fs.mkdirSync(process.env.TMPDIR, { recursive: true });

const ctx = await import("./constance-ctx.mjs");
const { STATE, SELF, HERE, ENV, store, arg, writeAtomic, alive, claudeOf, cliOf,
  readData, freshData, brainNow, agentOf, capId, brainCli, brainModel, readSettings,
  practiceMode, keyringAgents, boxProblem, runDir, jobDoneDir, jobDoneFile, dropJobTmp,
  tailFile, asAccepted, copySlots, historyFile, readHistory, limitsOf, sparePlan } = ctx;

// ---- paths -----------------------------------------------------------------
assert.equal(STATE, path.join(state, "omarchy/agent-usage-tabs"));
assert.equal(store.dir, path.join(STATE, "constance"));
assert.ok(SELF === path.join(HERE, "constance.mjs") && HERE.endsWith(`${path.sep}bin`), "SELF/HERE under bin/");
assert.ok(STATE.startsWith(root) && !STATE.startsWith("/home/"), "state under scratch, never real home");
assert.ok(ENV.PATH.startsWith(`${fakeHome}/.local/bin:`), "ENV.PATH prefixed with fake HOME bin");
assert.equal(os.tmpdir(), process.env.TMPDIR, "TMPDIR redirect took");

// ---- store: missing file, then cleanState on junk ---------------------------
assert.deepEqual(store.read(), { goal: null, jobs: [], next: 1, guards: {} });
fs.writeFileSync(store.file, JSON.stringify({ goal: "oops", guards: "bad", jobs: [null, "x", { id: 7 }] }));
assert.deepEqual(store.read(), { goal: null, jobs: [{ id: 7 }], next: 1, guards: {} }, "cleanState drops bad entries");
assert.equal(store.update((s) => { s.jobs.push({ id: 8 }); return "ok"; }), "ok");
assert.deepEqual(store.read().jobs.map((j) => j.id), [7, 8], "update round-trips through cleanState");

// ---- argv helper, writeAtomic, alive -----------------------------------------
{
  const argv = process.argv; process.argv = [...argv, "--ctx-flag", "yes"];
  assert.equal(arg("--ctx-flag"), "yes"); assert.equal(arg("--absent", "fb"), "fb");
  process.argv = argv;
  const f = path.join(root, "a.txt"); writeAtomic(f, "hello");
  assert.equal(fs.readFileSync(f, "utf8"), "hello");
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.includes(".tmp")), [], "no temp left");
}
assert.equal(alive(process.pid, "constance-ctx.test") && alive(process.pid), true, "self pid alive, cmdline matches");
assert.equal(alive(process.pid, "no-such-needle-zzz") || alive(-1) || alive(99999999), false);

// ---- agent/job helpers ---------------------------------------------------------
assert.deepEqual(claudeOf({ agents: [{ id: "grok" }, { id: "claude", name: "Claude" }] }), { id: "claude", name: "Claude" });
assert.equal(claudeOf({ agents: [] }), undefined);
assert.equal(cliOf({ agent: "devin" }), "devin");
assert.equal(cliOf({ agent: "devin", handedFrom: "x" }), "claude", "handedFrom jobs run Opus's cli");
assert.equal(cliOf({ agent: "nope" }), "");
assert.equal(capId("devin"), "Devin");
assert.equal(agentOf({ agents: [{ id: "grok" }] }, "grok").id, "grok");
assert.equal(brainCli("antigravity"), "agy"); assert.equal(brainCli("bogus"), "claude");
assert.equal(brainNow().id, "claude", "no settings -> Claude brain");
assert.equal(brainModel({ agents: [] }, { id: "claude" }), "opus");

// ---- STATE-file readers ---------------------------------------------------------
assert.deepEqual(readData(), { agents: [] }, "missing data.json");
fs.writeFileSync(path.join(STATE, "data.json"), "not json");
assert.deepEqual(readData(), { agents: [] }, "unparseable data.json");
fs.writeFileSync(path.join(STATE, "data.json"), JSON.stringify({ agents: [null, "x", { id: "grok" }], extra: 1 }));
assert.deepEqual(readData(), { agents: [{ id: "grok" }], extra: 1 }, "non-object agents filtered, payload kept");
fs.writeFileSync(path.join(STATE, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [{ id: "claude" }] }));
assert.equal(freshData().agents[0].id, "claude", "fresh data.json returned without a collector run");
assert.deepEqual(readSettings(), {}, "missing settings.json");
assert.equal(practiceMode(), false, "practice defaults off");
assert.deepEqual(keyringAgents(), []);
fs.writeFileSync(path.join(STATE, "settings.json"), JSON.stringify({ constancePractice: false, constanceKeyringAgents: ["copilot", 7] }));
assert.equal(practiceMode(), false); assert.deepEqual(keyringAgents(), ["copilot", "7"]);
assert.equal(boxProblem("nope"), "", "unknown agent -> '' without probing bwrap");
assert.equal(typeof boxProblem("devin"), "string"); // '' or a sandbox reason (may probe bwrap once)

// ---- job dirs / tmp ---------------------------------------------------------------
assert.equal(runDir({ dir: "/p", worktree: "/w" }), "/w"); assert.equal(runDir({ dir: "/p" }), "/p");
assert.equal(jobDoneDir({ dir: "/p", tmp: "/t" }), "/t");
assert.equal(jobDoneDir({ dir: "/p", tmp: "/t", worktree: "/w" }), "/w", "older copies wrote done in worktree");
assert.equal(jobDoneDir({ dir: "/p", tmp: "/t", doneInTmp: true, worktree: "/w" }), "/t", "doneInTmp jobs use their own tmp");
assert.equal(jobDoneFile({ dir: "/p", tmp: "/t", id: 3 }), path.join("/t", ".constance", "done-3.json"));
{
  const t = path.join(os.tmpdir(), "constance-job-test"); fs.mkdirSync(t, { recursive: true });
  const keep = path.join(root, "keep"); fs.mkdirSync(keep);
  dropJobTmp({ tmp: t }); dropJobTmp({ tmp: keep }); dropJobTmp({});
  assert.equal(fs.existsSync(t), false, "job tmp removed"); assert.equal(fs.existsSync(keep), true, "non-job tmp untouched");
}

// ---- tailFile / history / slots -----------------------------------------------------
{
  const f = path.join(root, "log.txt"); fs.writeFileSync(f, "x".repeat(100) + "TAIL");
  assert.equal(tailFile(f, 4), "TAIL"); assert.equal(tailFile(f, 1000).length, 104);
  assert.equal(tailFile(path.join(root, "none")), "");
}
fs.writeFileSync(historyFile(), [JSON.stringify({ goal: "g1" }), JSON.stringify({ kind: "ratio" }),
  JSON.stringify({ goal: "g2" })].join("\n") + "\n");
assert.deepEqual(readHistory().map((r) => r.goal), ["g1", "g2"], "history keeps goal rows, drops kind-marked");
assert.equal(historyFile(), path.join(STATE, "constance", "history.jsonl"));

const jobs = [
  { id: 1, agent: "devin", dir: "/p", copy: 1, status: "running" },
  { id: 2, agent: "devin", dir: "/p", copy: 2, status: "accepted" },
  { id: 3, agent: "grok", dir: "/p", copy: 1, status: "finished" },
  { id: 4, agent: "devin", dir: "/q", copy: 1, status: "merged" },
  { id: 5, agent: "devin", dir: "/p", status: "running" }, // no copy: not a slot
  { id: 6, agent: "devin", dir: "/p", copy: 3, status: "held" }, // parked copy still holds its number
  { id: 7, agent: "devin", dir: "/p", copy: 4, status: "finished" },
  { id: 8, agent: "devin", dir: "/p", copy: 5, status: "merged" },
];
assert.deepEqual(copySlots({ jobs }, "devin", "/p").map((j) => j.id), [1, 6],
  "held copies hold slots; accepted/finished/merged free them");
assert.equal(asAccepted(jobs).find((j) => j.id === 4).status, "accepted", "merged counts as accepted");
assert.equal(asAccepted(jobs).find((j) => j.id === 1).status, "running", "others untouched");
assert.deepEqual(limitsOf({ limits: [{ name: "Session" }] }), [{ name: "Session" }]);
assert.deepEqual(limitsOf({ accounts: [{}, { limits: [{ name: "W" }] }] }), [{ name: "W" }]);
assert.deepEqual(limitsOf({}), []);
assert.equal(typeof sparePlan(null, { agents: [] }), "object", "sparePlan on empty data doesn't throw");

// ---- CONSTANCE_INSTANCE store dirs ---------------------------------------------------
// ctx reads CONSTANCE_INSTANCE once at import time, so each instance needs a
// fresh module instance: a query string makes the specifier distinct. A keeps
// the base dir (same as unset); B and C get -b/-c siblings under the scratch
// state dir — nothing here may touch the real home.
{
  const saved = process.env.CONSTANCE_INSTANCE, dirs = {};
  for (const id of ["A", "B", "C", ""]) {
    if (id) process.env.CONSTANCE_INSTANCE = id; else delete process.env.CONSTANCE_INSTANCE;
    dirs[id || "unset"] = (await import(`./constance-ctx.mjs?inst=${id || "none"}`)).store.dir;
  }
  if (saved === undefined) delete process.env.CONSTANCE_INSTANCE; else process.env.CONSTANCE_INSTANCE = saved;
  assert.equal(dirs.unset, dirs.A, "unset keeps the base dir, same as instance A");
  assert.notEqual(dirs.B, dirs.A); assert.notEqual(dirs.C, dirs.A); assert.notEqual(dirs.B, dirs.C);
  assert.ok(dirs.B.endsWith(`${path.sep}constance-b`) && dirs.C.endsWith(`${path.sep}constance-c`),
    "B/C get sibling constance-b/constance-c dirs");
  for (const d of Object.values(dirs)) assert.ok(d.startsWith(root), "instance dirs stay under scratch");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-ctx.test.mjs: ok");
