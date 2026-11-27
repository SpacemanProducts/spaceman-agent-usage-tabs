// constance-commands.mjs: dispatch(cmd, handlers) routes the driver's internal
// commands to handlers supplied by constance.mjs and owns the read-only ones
// itself. The module resolves its state dir at import time, so the fake
// HOME/XDG_STATE_HOME are set BEFORE the dynamic import. Commands that fail()
// (process.exit) run in a child process.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-commands-")); break; } catch {}
}
assert.ok(root, "scratch root");
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(fakeHome, { recursive: true }); fs.mkdirSync(state, { recursive: true });
process.env.HOME = fakeHome; process.env.XDG_STATE_HOME = state;

const MOD = pathToFileURL(path.join(new URL(".", import.meta.url).pathname, "constance-commands.mjs")).href;
const ctx = await import("./constance-ctx.mjs");
const { store } = ctx;
const { dispatch } = await import("./constance-commands.mjs");

// Capture stdout for the commands that print through ctx's out().
const printed = [];
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (s) => { printed.push(String(s)); return true; };
const argv = process.argv;
const withArgv = (a, fn) => { process.argv = ["node", "constance.mjs", ...a]; try { return fn(); } finally { process.argv = argv; } };
const lastOut = () => printed.splice(0).join("").trim();

// ---- driver-internal commands reach the passed-in handlers ------------------
for (const cmd of ["start", "delegate", "review", "jobs", "stop", "takeover", "goals", "handoff", "batchreview", "recover", "watch", "drive", "wait"]) {
  let hits = 0, ret;
  ret = await withArgv([cmd], () => dispatch(cmd, { [cmd]: () => { hits++; return "R"; } }));
  assert.equal(hits, 1, `${cmd} called its handler once`);
  if (["drive", "wait", "watch"].includes(cmd)) assert.equal(ret, "R", `${cmd} returns the handler's value`);
}
// selfmerge hands its numeric argv[3] to the handler.
{
  let got; await withArgv(["selfmerge", "7"], () => dispatch("selfmerge", { selfmerge: (n) => { got = n; } }));
  assert.equal(got, 7);
}
// A driver command with no handler fails (child-process covered below).

// ---- owned commands under the fake state dir --------------------------------
// note: logs a "note" entry and prints "noted".
await withArgv(["note", "hello", "world"], () => dispatch("note", {}));
assert.equal(lastOut(), "noted");
assert.equal(store.readLog().at(-1).kind, "note");
assert.equal(store.readLog().at(-1).text, "hello world");

// lesson: adds to lessons.json, logs kind "lesson"; blank text fails (child below).
await withArgv(["lesson", "test lesson", "two"], () => dispatch("lesson", {}));
assert.equal(lastOut(), "lesson added");
assert.ok(store.readLog().some((e) => e.kind === "lesson" && e.text === "test lesson two"));
const lessons = JSON.parse(fs.readFileSync(path.join(store.dir, "lessons.json"), "utf8"));
assert.ok(lessons.lessons.includes("test lesson two"), "lesson persisted under the fake state dir");

// signals: prints the (empty) recent-signals list as JSON.
await withArgv(["signals"], () => dispatch("signals", {}));
assert.deepEqual(JSON.parse(lastOut()), []);

// ---- fail() paths exit the process: run them in a child ----------------------
const runChild = (code) => spawnSync(process.execPath, ["--input-type=module", "-e", code], {
  env: { ...process.env, HOME: fakeHome, XDG_STATE_HOME: state, CMD_MOD: MOD }, encoding: "utf8" });

// Unknown command prints the usage line and exits 1.
{
  const r = runChild(`const {dispatch}=await import(process.env.CMD_MOD); await dispatch("bogus-cmd",{});`);
  assert.equal(r.status, 1, "unknown command exits 1");
  assert.match(r.stderr, /Usage: constance\.mjs start\|status\|remote/, "usage line on stderr");
  assert.match(r.stderr, /delegate/, "usage lists delegate");
}
// A driver command without its handler fails with the constance-commands message.
{
  const r = runChild(`const {dispatch}=await import(process.env.CMD_MOD); await dispatch("delegate",{});`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"delegate" is handled by constance\.mjs/);
}
// lesson with no text fails with its usage line.
{
  const r = runChild(`process.argv=["node","constance.mjs","lesson"]; const {dispatch}=await import(process.env.CMD_MOD); await dispatch("lesson",{});`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: lesson TEXT/);
}
// prodreport with no goal record in the (still empty) state dir fails in a child.
{
  const r = runChild(`const {dispatch}=await import(process.env.CMD_MOD); await dispatch("prodreport",{});`);
  assert.notEqual(r.status, 0, "prodreport exits non-zero with no goal record");
  assert.match(r.stderr, /no goal record/, r.stderr);
}
// With one goal record in history.jsonl it prints that goal's report.
fs.writeFileSync(path.join(store.dir, "history.jsonl"), JSON.stringify({
  id: "g-1", text: "Item 14 test goal", dir: "/p", startedAt: 1000, finishedAt: 4000,
  status: "done", outcome: "done", jobs: 2, sentBack: 0, tokens: 1_000_000,
  leverage: { perPct: 500_000 }, needsOwner: "",
}) + "\n");
await withArgv(["prodreport"], () => dispatch("prodreport", {}));
const prodReport = lastOut();
assert.ok(prodReport.includes("Constance productivity report"), prodReport);
assert.ok(prodReport.includes('Goal g-1 "Item 14 test goal"'), prodReport);

process.stdout.write = realWrite;
fs.rmSync(root, { recursive: true, force: true });
console.log("constance-commands.test.mjs: ok");
