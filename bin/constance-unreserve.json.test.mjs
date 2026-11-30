// constance-commands.mjs `unreserve --json`: the panel's "Clear stuck" chip
// JSON.parse's the answer, so --json must always print JSON — [] when nothing
// is stuck, never the "No stuck jobs" sentence. The plain (non-json) listing
// keeps its sentence. State resolves at import time, so the fake HOME is set
// BEFORE the dynamic imports. Run: node bin/constance-unreserve.json.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-unreserve-json-")); break; } catch {}
}
assert.ok(root, "scratch root");
process.env.HOME = path.join(root, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
delete process.env.XDG_STATE_HOME;

const { store } = await import("./constance-ctx.mjs");
const { dispatch } = await import("./constance-commands.mjs");

const printed = [];
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (s) => { printed.push(String(s)); return true; };
const argv = process.argv;
const withArgv = (a, fn) => { process.argv = ["node", "constance.mjs", ...a]; try { return fn(); } finally { process.argv = argv; } };
const lastOut = () => printed.splice(0).join("").trim();

// No stuck jobs at all: --json prints [] (parseable), plain prints the sentence.
store.update((s) => {
  s.goal = { id: "g1", status: "running", text: "t", dir: root };
  s.jobs = [
    { id: 1, agent: "agy", status: "finished", files: ["a.mjs"], finishedAt: 1 },
    { id: 2, agent: "copilot", status: "conflict", files: ["b.mjs"] },
  ];
  return s;
});
await withArgv(["unreserve", "--json"], () => dispatch("unreserve", {}));
assert.deepEqual(JSON.parse(lastOut()), [], "unreserve --json with nothing stuck prints []");

await withArgv(["unreserve"], () => dispatch("unreserve", {}));
assert.match(lastOut(), /No stuck jobs/, "plain unreserve still prints the calm sentence");

// A stuck job: --json prints the rows as before.
store.update((s) => {
  s.jobs.push({ id: 3, agent: "devin", status: "running", pid: 2 ** 22 + 999, files: ["c.mjs"] });
  return s;
});
await withArgv(["unreserve", "--json"], () => dispatch("unreserve", {}));
const rows = JSON.parse(lastOut());
assert.equal(rows.length, 1);
assert.equal(rows[0].id, 3);
assert.deepEqual(rows[0].files, ["c.mjs"]);

process.stdout.write = realWrite;
fs.rmSync(root, { recursive: true, force: true });
console.log("constance-unreserve.json.test.mjs: ok");
