// Constance land-suite watchdog: every FULL_SUITE_EVERY landings the whole test
// suite runs once in the background (the per-job gate only ever runs a job's
// AFFECTED tests — see constance-autoland.mjs). When that suite goes red,
// `culprit` bisects the landings since the last green run to name the merge
// that first made it fail, and `plan` turns that into a revert + flag + log
// line for the caller to execute through safeGit. No git calls live here:
// the caller injects `runTests` and does the revert itself.
//
// Everything is pure functions plus one small JSON state file (landsuite.json)
// that is read tolerantly — a missing or broken file just means "no landings
// counted yet".

import fs from "node:fs";
import path from "node:path";
import { FULL_SUITE_EVERY } from "./constance-autoland.mjs";

const stateFile = (stateDir) => path.join(stateDir, "landsuite.json");

// landsuite.json is { sinceLast: <landings since the suite last ran> }. Any
// read or parse problem counts as zero — the watchdog must never crash a run
// over its own bookkeeping.
function readState(stateDir) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(stateDir), "utf8"));
    const n = Number(s?.sinceLast);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

// Temp file + rename so a reader never sees a torn file, kept local so this
// module never imports the whole constance store.
function writeState(stateDir, sinceLast) {
  fs.mkdirSync(stateDir, { recursive: true });
  const f = stateFile(stateDir);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ sinceLast })}\n`);
  fs.renameSync(tmp, f);
}

// True once every FULL_SUITE_EVERY landings. `landedSinceLastRun` is how many
// landings happened since the caller last asked (a number; `true` counts as
// one). The count carries its remainder, so a batch of 15 fires once and
// leaves 5 toward the next window.
export function due(stateDir, { landedSinceLastRun = 0 } = {}) {
  const n = Number(landedSinceLastRun);
  const add = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  const total = readState(stateDir) + add;
  if (total >= FULL_SUITE_EVERY) {
    writeState(stateDir, total - FULL_SUITE_EVERY);
    return true;
  }
  if (add) writeState(stateDir, total);
  return false;
}

const isPass = (r) => !!r && typeof r === "object" && r.ok === true;
const isFail = (r) => !!r && typeof r === "object" && r.ok === false;

// First failing test's display name out of a runTests result. `failing` may be
// a string, a list of names, or entries shaped { test } / { name }.
function failingName(result) {
  const f = result?.failing;
  const one = Array.isArray(f) ? f[0] : f;
  if (one && typeof one === "object") return String(one.test ?? one.name ?? "");
  return String(one ?? "");
}

// Bisect `landings` (oldest first, each { jobId, mergeCommit }) for the first
// one whose suite run fails. `runTests(uptoIndex)` runs the suite with
// landings[0..uptoIndex] applied and resolves { ok, failing, tail }; uptoIndex
// -1 means "before the first landing" (the base). Returns
// { jobId, mergeCommit, failing, tail } or null when there is nothing clean to
// blame: no landings, a green newest run, a red base (flaky or pre-existing),
// or a non-monotone boundary.
export async function culprit(landings, runTests) {
  if (!Array.isArray(landings) || !landings.length || typeof runTests !== "function") return null;
  const run = async (i) => {
    try {
      return await runTests(i);
    } catch {
      return null;
    }
  };
  const last = landings.length - 1;
  const newest = await run(last);
  if (isPass(newest) || !isFail(newest)) return null;

  // A red base means the breakage predates every landing in the batch.
  const base = await run(-1);
  if (isFail(base)) return null;

  // Smallest index whose run fails. Bisect assumes the suite stays red once
  // it goes red; the boundary check below catches a lie.
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (isFail(await run(mid))) hi = mid; else lo = mid + 1;
  }
  if (!isFail(await run(lo))) return null;
  if (lo > 0 ? !isPass(await run(lo - 1)) : !isPass(base)) return null;

  const at = await run(lo);
  const landing = landings[lo] || {};
  return {
    jobId: landing.jobId ?? null,
    mergeCommit: landing.mergeCommit ?? null,
    failing: at?.failing ?? null,
    tail: at?.tail ?? "",
  };
}

const tailLines = (text, n = 20) =>
  String(text || "").replace(/\n+$/, "").split("\n").slice(-n).join("\n");

// The caller-facing plan for a culprit() result: which merge to revert, which
// job to flag, and the one-line log entry. Null in, null out.
export function plan(result) {
  if (!result) return null;
  const test = failingName(result) || "unknown test";
  const tail = tailLines(result.tail);
  const log = `suite failed after job ${result.jobId ?? "?"}: ${test}${tail ? `\n${tail}` : ""}`;
  return { revert: result.mergeCommit ?? null, flag: result.jobId ?? null, log };
}
