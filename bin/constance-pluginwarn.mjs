// constance-pluginwarn.mjs — finds Constance goals that point at the live
// plugin folder. Job 1550: an old goal's dir was the plugin folder and its
// jobs merged into the shell's watched code. resolveDir (constance.mjs) and
// the landing backstop (constance-landing.mjs) refuse it now, but goals saved
// before that — or queued by hand — still sit in the state dirs. This scans
// every instance's state dir (A is the base constance dir, B/C the -b/-c
// siblings, bin/constance-instances.mjs) read-only — nothing is created — and
// returns one row per goal that would be refused if it started:
//
//   { instance, kind: "goal"|"queue", id, text, dir, status?, needsApproval? }
//
// "goal" is the instance's saved goal while it is still running or paused (a
// finished one is history and can't start anything); "queue" is a
// goal-queue.json entry, which starts by itself when the goal before it ends
// well. The folder test is insidePluginsDir (bin/scratch-root.mjs), the same
// rule resolveDir applies.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";
import { readGoalQueue } from "./constance-goalqueue.mjs";
import { insidePluginsDir } from "./scratch-root.mjs";

const firstLine = (t) => String(t || "").split("\n")[0].trim().slice(0, 120);
const ACTIVE = new Set(["running", "paused"]);

export function pluginDirGoals({ env = process.env, base = stateDir(env) } = {}) {
  const rows = [];
  for (const id of INSTANCES) {
    const dir = instStateDir(id, base);
    let st;
    try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    let goal = null;
    try { goal = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8")).goal; } catch {}
    if (goal && typeof goal === "object" && typeof goal.dir === "string" && ACTIVE.has(goal.status) && insidePluginsDir(goal.dir)) {
      rows.push({ instance: id, kind: "goal", id: goal.id, text: firstLine(goal.text), dir: goal.dir, status: goal.status });
    }
    for (const g of readGoalQueue(dir).goals) {
      if (g && typeof g.dir === "string" && insidePluginsDir(g.dir)) {
        rows.push({ instance: id, kind: "queue", id: g.id, text: firstLine(g.text), dir: g.dir, ...(g.needsApproval === true ? { needsApproval: true } : {}) });
      }
    }
  }
  return rows;
}

// `node constance-pluginwarn.mjs [--json]`: the same rows the `C
// plugin-dir-goals` command prints (constance-commands.mjs), for callers that
// shouldn't boot all of constance.mjs — the panel's warning line is one.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = pluginDirGoals();
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify(rows) + "\n");
  } else if (!rows.length) {
    console.log("No goals point at the plugin folder.");
  } else {
    for (const r of rows) console.log(`Constance ${r.instance}: ${r.kind === "queue" ? "queued goal" : "goal"} ${r.id} — ${r.dir}`);
  }
}
