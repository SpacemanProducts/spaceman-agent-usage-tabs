// constance-opus-bench.mjs: the fake goal runs to the end on this checkout, every
// brain run is a fresh session (no --resume), the work is the same as in the old
// mode (one job per item, all accepted), and her context stays small.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runBench, tokens } from "./constance-opus-bench.mjs";

assert.equal(tokens(0), 0); assert.equal(tokens(1), 1); assert.equal(tokens(8), 2); assert.equal(tokens(9), 3);

// Run the bench where the self-merge suite box can host it. There /var/tmp is
// read-only, so runBench's scratch root falls back to ~/.cache — which must not
// be under /tmp: every worker's own sandbox binds a fresh job tmp over /tmp and
// would hide the fake agent binaries and fake HOME (the real devin CLI then runs
// and fails "Login canceled"). The project folder is the one writable place a
// worker's sandbox keeps, so HOME points at a scratch dir inside it. The worker
// sandbox also mounts a tmpfs over /run/user/<uid>, which needs that folder to
// exist already; the suite box's /run starts empty.
const here = path.dirname(fileURLToPath(import.meta.url));
const benchHome = path.join(path.dirname(here), ".opus-bench-home");
fs.mkdirSync(benchHome, { recursive: true });
try { fs.mkdirSync(`/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}`, { recursive: true }); } catch {}
const savedHome = process.env.HOME;
process.env.HOME = benchHome;
try {
  const r = await runBench({ items: 4 });
  assert.equal(r.jobs, 4, "one job per item: " + JSON.stringify(r));
  assert.equal(r.accepted, 4, "all accepted");
  assert.equal(r.resumes, 0, "no session is ever resumed");
  assert.equal(r.sessions, r.brainRuns, "every brain run is its own session");
  assert.equal(r.kinds[0], "plan", "a planning step first");
  assert.ok(r.kinds.includes("review"), "then review steps: " + r.kinds);
  assert.ok(r.kinds.every((k) => k === "plan" || k === "review"));
  assert.ok(r.turns >= 4 * 2, "a delegate and a review per item at least");
  assert.ok(r.inputTokens > 0 && r.peakTokens > 0 && r.peakTokens * r.brainRuns >= r.perRun[0].peakTokens);
  // No step's context grows with the goal: each one starts from the short handoff.
  assert.ok(r.peakTokens < 6000, "her largest context stays small: " + r.peakTokens);
} finally {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  fs.rmSync(benchHome, { recursive: true, force: true });
}
console.log("constance-opus-bench: tests passed");
