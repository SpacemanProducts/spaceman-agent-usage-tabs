// A finished goal's full report: the driver keeps the brain's whole final message
// in report-<goal id>.txt in her state dir, while the goal record and the log keep
// only its last 4000 characters. The panel's "Last goal · Show report" fetches it
// whole through `C report`. Falls back to the stored (clipped) report, then the
// fail reason. A goal id that isn't a plain id never names a file.
import fs from "node:fs";
import path from "node:path";
import { readSamples, summarize, SLOTS } from "./constance-devinmetric.mjs";
import { isNetworkError } from "./constance-netretry.mjs";

export const reportFile = (dir, id) => path.join(dir, `report-${id}.txt`);

// Save a final report without making the goal status update depend on disk I/O.
// The temporary file is in the state directory, so rename replaces the report
// atomically on the same filesystem. Invalid inputs and all I/O failures are
// deliberately silent.
export function saveReport(dir, id, text) {
  if (!dir) return false;
  const safeId = typeof id === "string" || typeof id === "number" ? String(id) : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(safeId)) return false;
  if (typeof text !== "string" || !text.trim()) return false;
  let tmp = "";
  try {
    tmp = path.join(dir, `.report-${safeId}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, reportFile(dir, safeId));
    tmp = "";
    return true;
  } catch {
    if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
    return false;
  }
}

// One Devin-slot metric line under a non-empty report: how full her copy
// slots stayed over the goal's own window (startedAt -> finishedAt, or now
// while it still runs). Nothing is added when the metric has no samples —
// summarize() then answers "not available" and filledPct stays null.
function withDevinMetric(dir, goal, text) {
  if (!text) return text;
  try {
    const m = summarize(readSamples(dir), {
      from: Number.isFinite(goal.startedAt) ? goal.startedAt : undefined,
      to: Number.isFinite(goal.finishedAt) ? goal.finishedAt : Date.now(),
    });
    if (!Number.isFinite(m.filledPct)) return text;
    return `${text}\nDevin slots filled: ${m.filledPct}% (target ${m.target}%), avg running ${m.avgRunning} of ${SLOTS}`;
  } catch { return text; }
}

// While a step runs, its raw stdout sits in report-<id>.step-<session>.txt;
// report-<id>.txt appears only after the step ends (and only when its output
// isn't a network error). A live step's report is the newest usable step
// file: newest by mtime, trimmed text non-empty, never a connectivity error.
function liveStepReport(dir, id) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return ""; }
  const prefix = `report-${id}.step-`;
  let bestText = "", bestMtime = -Infinity;
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".txt")) continue;
    const p = path.join(dir, name);
    try {
      const text = fs.readFileSync(p, "utf8").trim();
      if (!text || isNetworkError(text)) continue;
      const mt = fs.statSync(p).mtimeMs;
      if (mt > bestMtime) { bestMtime = mt; bestText = text; }
    } catch {}
  }
  return bestText;
}

export function goalReport(dir, goal) {
  if (!goal || typeof goal !== "object") return "";
  const id = String(goal.id || "");
  let text = "";
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    try { text = fs.readFileSync(reportFile(dir, id), "utf8").trim(); } catch {}
    if (!text) text = liveStepReport(dir, id);
  }
  if (!text) {
    const r = typeof goal.report === "string" ? goal.report.trim() : "";
    text = r || (typeof goal.failReason === "string" ? goal.failReason.trim() : "");
  }
  return withDevinMetric(dir, goal, text);
}
