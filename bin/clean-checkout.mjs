#!/usr/bin/env node
// Clean-checkout test sweep: clone the constance-next branch of this repo into
// a scratch folder under /var/tmp or the ignored .cthome.clean directory
// (never inside ~/.config/omarchy/plugins —
// writes there reload the bar), run every bin/*.test.mjs in the clone with
// HOME pointed at a separate scratch fake home, print one line per failing
// test (followed by its last output lines) and a final "N passed, M failed" line, and exit non-zero on any
// failure. Both scratch folders are removed afterwards.
//
//   node bin/clean-checkout.mjs [srcRepo]
//
// srcRepo defaults to this script's own repo; CLEAN_CHECKOUT_SRC and
// CLEAN_CHECKOUT_BRANCH env vars override it (used by the test to point at a
// tiny scratch repo). CLEAN_CHECKOUT_TIMEOUT_MS sets the per-test timeout
// (default 10 minutes).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

const TEST_TIMEOUT_MS = Number(process.env.CLEAN_CHECKOUT_TIMEOUT_MS) || 10 * 60 * 1000;

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[k];
  return env;
}

// Clone src@branch into a fresh scratch dir, run its bin tests, clean up.
// Returns the process exit code. `log` receives the report lines.
export function runCleanCheckout({ src = repoRoot, branch = "constance-next", log = console.log } = {}) {
  const scratch = (prefix) => makeScratchDir(prefix, {
    bases: ["/var/tmp", { dir: path.join(repoRoot, ".cthome.clean"), prefix }],
    skipTmp: true,
    tmpFallback: false,
  });
  const work = scratch("clean-checkout-");
  const home = scratch("clean-home-");
  if (!work || !home) {
    log(`clean-checkout: could not make scratch dirs under /var/tmp or ${path.join(repoRoot, ".cthome.clean")}`);
    for (const d of [work, home]) if (d) fs.rmSync(d, { recursive: true, force: true });
    return 2;
  }
  try {
    const clone = spawnSync("git", ["clone", "--quiet", "--branch", branch, src, work], {
      encoding: "utf8",
      env: cleanEnv(),
    });
    if (clone.status !== 0) {
      log(`clean-checkout: git clone --branch ${branch} ${src} failed: ${(clone.stderr || clone.stdout || "").trim()}`);
      return 2;
    }
    const binDir = path.join(work, "bin");
    const tests = fs.existsSync(binDir)
      ? fs.readdirSync(binDir).filter((f) => f.endsWith(".test.mjs")).sort()
      : [];
    if (!tests.length) {
      log("clean-checkout: no bin/*.test.mjs in the clone");
      return 2;
    }
    let passed = 0, failed = 0;
    for (const f of tests) {
      const r = spawnSync(process.execPath, [path.join(binDir, f)], {
        cwd: work,
        encoding: "utf8",
        timeout: TEST_TIMEOUT_MS,
        env: cleanEnv({ HOME: home }),
        maxBuffer: 64 * 1024 * 1024,
      });
      if (r.status === 0) { passed++; continue; }
      failed++;
      const why = r.error ? String(r.error.message || r.error) : r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
      log(`FAIL bin/${f} (${why})`);
      // The failing test's last lines, so a flake can be diagnosed from the
      // result file alone (the sweep's output is otherwise thrown away).
      const tail = `${r.stdout || ""}${r.stderr || ""}`.trimEnd().split("\n").slice(-25);
      for (const line of tail) if (line.trim()) log(`  | ${line.slice(0, 400)}`);
    }
    log(`${passed} passed, ${failed} failed`);
    return failed ? 1 : 0;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const src = process.argv[2] || process.env.CLEAN_CHECKOUT_SRC || repoRoot;
  const branch = process.env.CLEAN_CHECKOUT_BRANCH || "constance-next";
  process.exit(runCleanCheckout({ src, branch }));
}
