// A finished goal's full report: the driver keeps the brain's whole final message
// in report-<goal id>.txt in her state dir, while the goal record and the log keep
// only its last 4000 characters. The panel's "Last goal · Show report" fetches it
// whole through `C report`. Falls back to the stored (clipped) report, then the
// fail reason. A goal id that isn't a plain id never names a file.
import fs from "node:fs";
import path from "node:path";
import { readSamples, summarize, SLOTS } from "./constance-devinmetric.mjs";

export const reportFile = (dir, id) => path.join(dir, `report-${id}.txt`);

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

export function goalReport(dir, goal) {
  if (!goal || typeof goal !== "object") return "";
  const id = String(goal.id || "");
  let text = "";
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    try { text = fs.readFileSync(reportFile(dir, id), "utf8").trim(); } catch {}
  }
  if (!text) {
    const r = typeof goal.report === "string" ? goal.report.trim() : "";
    text = r || (typeof goal.failReason === "string" ? goal.failReason.trim() : "");
  }
  return withDevinMetric(dir, goal, text);
}
