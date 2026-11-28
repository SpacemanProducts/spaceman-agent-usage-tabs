// Tests for constance-addinstance.mjs: addInstance({env}) picks the next missing
// instance (B, then C), makes only its state dir and reports { full: true } once
// all three exist. Everything lives in a mktemp XDG_STATE_HOME under /var/tmp
// (never /tmp per the job brief, never the real home); the temp dir is removed
// at the end. Run: node bin/constance-addinstance.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addInstance } from "./constance-addinstance.mjs";
import { stateDir as baseStateDir } from "./constance-jobs.mjs";
import { stateDir as instStateDir } from "./constance-instances.mjs";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-addinstance-")); break; } catch {}
}
assert.ok(root, "scratch root");

let cases = 0;
const scratch = () => {
  const dir = path.join(root, `case-${cases++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

// --- A present: adds B, then C, then reports full ---------------------------
{
  const env = { XDG_STATE_HOME: path.join(scratch(), "state") };
  const base = baseStateDir(env);
  const dirA = instStateDir("A", base), dirB = instStateDir("B", base), dirC = instStateDir("C", base);
  assert.equal(dirB, `${base}-b`);
  assert.equal(dirC, `${base}-c`);

  fs.mkdirSync(dirA, { recursive: true });
  const fileA = path.join(dirA, "jobs.json");
  fs.writeFileSync(fileA, JSON.stringify({ goal: "keep me", jobs: [], next: 1 }));
  const statA = fs.statSync(fileA);

  assert.deepEqual(addInstance({ env }), { id: "B" }, "first call adds B");
  assert.ok(fs.statSync(dirB).isDirectory(), "constance-b created");
  assert.equal(fs.existsSync(dirC), false, "C not created yet");

  // A file already inside B's dir must survive the next add untouched.
  const fileB = path.join(dirB, "log.jsonl");
  fs.writeFileSync(fileB, "b-log-line\n");
  const statB = fs.statSync(fileB);

  assert.deepEqual(addInstance({ env }), { id: "C" }, "second call adds C");
  assert.ok(fs.statSync(dirC).isDirectory(), "constance-c created");

  assert.deepEqual(addInstance({ env }), { full: true }, "all three exist: full");
  assert.deepEqual(addInstance({ env }), { full: true }, "stays full");

  const afterA = fs.statSync(fileA), afterB = fs.statSync(fileB);
  assert.equal(fs.readFileSync(fileA, "utf8"), JSON.stringify({ goal: "keep me", jobs: [], next: 1 }), "A's file content untouched");
  assert.equal(fs.readFileSync(fileB, "utf8"), "b-log-line\n", "B's file content untouched");
  assert.equal(afterA.mtimeMs, statA.mtimeMs, "A's file mtime untouched");
  assert.equal(afterB.mtimeMs, statB.mtimeMs, "B's file mtime untouched");
}

// --- B missing but C present: still returns B -------------------------------
{
  const env = { XDG_STATE_HOME: path.join(scratch(), "state") };
  const base = baseStateDir(env);
  fs.mkdirSync(instStateDir("A", base), { recursive: true });
  fs.mkdirSync(instStateDir("C", base), { recursive: true });

  assert.deepEqual(addInstance({ env }), { id: "B" }, "skips the existing C and fills the gap");
  assert.ok(fs.statSync(instStateDir("B", base)).isDirectory(), "constance-b created");
}

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-addinstance.test.mjs: ok");
