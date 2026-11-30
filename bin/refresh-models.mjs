// Force one agent's live model list to be re-fetched on the next collector
// run: expire its live-models.json entry, then run collect.mjs so the refresh
// happens now instead of waiting out the 6-hour cache.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { COMMANDS } from "./live-models.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function stateDir() {
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "omarchy", "agent-usage-tabs");
}

// Marks cache[agentId].at = 0 so liveModels() treats the entry as stale while
// keeping its models list (the last-good fallback). Never touches other
// entries, creates nothing when the file is missing, and returns an error
// string instead of throwing on unreadable JSON. Returns null on success.
export function expireLive(dir, agentId) {
  const file = path.join(dir, "live-models.json");
  let cache;
  try {
    cache = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    return e && e instanceof SyntaxError ? `live-models.json is not valid JSON: ${e.message}` : `could not read live-models.json: ${e.message}`;
  }
  if (!cache || typeof cache !== "object") return "live-models.json is not valid JSON: top level is not an object";
  const entry = cache[agentId];
  if (!entry || typeof entry !== "object") return null;
  entry.at = 0;
  try {
    fs.writeFileSync(file, JSON.stringify(cache));
  } catch (e) {
    return `could not write live-models.json: ${e.message}`;
  }
  return null;
}

export function runCollect(args, { spawn = spawnSync } = {}) {
  const r = spawn(process.execPath, [path.join(HERE, "collect.mjs"), ...args], { stdio: "inherit" });
  return r.status == null ? 1 : r.status;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [agentId, ...rest] = process.argv.slice(2);
  if (!agentId || !COMMANDS[agentId]) {
    if (agentId) console.log(`No live model list for ${agentId}.`);
    process.exit(0);
  }
  const err = expireLive(stateDir(), agentId);
  if (err) console.log(err);
  process.exit(runCollect(rest));
}
