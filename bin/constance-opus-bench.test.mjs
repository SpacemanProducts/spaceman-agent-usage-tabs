// constance-opus-bench.mjs: the fake goal runs to the end on this checkout, every
// brain run is a fresh session (no --resume), the work is the same as in the old
// mode (one job per item, all accepted), and her context stays small.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runBench, tokens } from "./constance-opus-bench.mjs";
import { makeScratchDir } from "./scratch-root.mjs";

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
const repoRoot = path.dirname(here);
// The bench HOME goes to /var/tmp, else the account's ~/.cache, else the
// checkout — but never the live plugin folder: the shell reloads every plugin
// on each write there, and a bench HOME in it once reloaded the bar thousands
// of times a minute (bin/scratch-root.mjs).
let accountHome = "";
try { accountHome = os.userInfo().homedir; } catch {}
const benchHome = makeScratchDir("constance-opus-bench-home-", {
  bases: ["/var/tmp", ...(accountHome ? [path.join(accountHome, ".cache")] : []), { dir: repoRoot, prefix: ".opus-bench-home-" }],
  skipTmp: true, tmpFallback: false,
});
if (!benchHome) throw new Error("constance-opus-bench: no bench HOME outside /tmp and the Omarchy plugins folder; make /var/tmp writable");
try {
// runBench's scratch root falls back /var/tmp -> ~/.cache (benchHome/.cache
// while HOME points here) -> os.tmpdir(). Every worker's own sandbox binds a
// fresh job tmp over /tmp and hides anything under it — the fake agent
// binaries, the fake HOME and the bench repo — so the real agent CLIs then run
// and fail "Login canceled". Fail fast with a clear message instead.
const underTmp = (p) => p === "/tmp" || p.startsWith("/tmp/");
let scratchBase = "";
for (const base of ["/var/tmp", path.join(benchHome, ".cache")]) {
  try { fs.mkdirSync(base, { recursive: true }); scratchBase = base; break; } catch {}
}
if (!scratchBase) scratchBase = os.tmpdir();
if (underTmp(repoRoot)) {
  throw new Error(`constance-opus-bench: this checkout is under /tmp (${repoRoot}); worker sandboxes hide /tmp — run the test from a checkout outside /tmp`);
}
if (underTmp(scratchBase)) {
  throw new Error(`constance-opus-bench: scratch root would be under /tmp (${scratchBase}); worker sandboxes hide /tmp — make /var/tmp writable`);
}
try { fs.mkdirSync(`/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}`, { recursive: true }); } catch {}
} catch (e) {
  fs.rmSync(benchHome, { recursive: true, force: true });
  throw e;
}
const savedHome = process.env.HOME;
process.env.HOME = benchHome;
// constance-firstrun.mjs's mayLaunchReal() refuses the first real delegate on a
// machine whose job store is empty until settings.json carries
// "constanceFirstRunDone": true. runBench() creates its fake state dir itself,
// so for the duration of the bench every settings.json write gets the key
// merged in — wherever it comes from, with every existing key kept.
const realWriteFileSync = fs.writeFileSync;
fs.writeFileSync = function (file, data, ...rest) {
  if (typeof file === "string" && file.endsWith("settings.json") && typeof data === "string") {
    try {
      const s = JSON.parse(data);
      if (s && typeof s === "object" && !Array.isArray(s)) {
        data = JSON.stringify({ ...s, constanceFirstRunDone: true, constanceDevinPlanQuota: true });
      }
    } catch {}
    realWriteFileSync.call(this, path.join(path.dirname(file), "live-models.json"), JSON.stringify({
      devin: { models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }] },
    }));
  }
  return realWriteFileSync.call(this, file, data, ...rest);
};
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
  fs.writeFileSync = realWriteFileSync;
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  fs.rmSync(benchHome, { recursive: true, force: true });
}
console.log("constance-opus-bench: tests passed");
