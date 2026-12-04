// goalReport: the whole report file wins over the clipped copy on the goal;
// while a step runs (report-<id>.txt not yet written) the newest usable
// report-<id>.step-*.txt stands in — never a network-error file; then the
// stored report, then the fail reason; odd ids never name a file.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeScratchDir } from "./scratch-root.mjs";
import { goalReport, reportFile } from "./constance-report.mjs";

const dir = makeScratchDir("constance-report-");
assert.ok(dir, "scratch dir");
try {
  const full = "Start of the report.\n" + "x".repeat(6000) + "\nEnd.";
  fs.writeFileSync(reportFile(dir, "4d893c99"), full + "\n");
  assert.equal(goalReport(dir, { id: "4d893c99", report: full.slice(-4000) }), full, "the whole file, not the clipped 4000");
  assert.equal(goalReport(dir, { id: "nofile", report: "  kept copy  " }), "kept copy", "no file: the stored report");
  assert.equal(goalReport(dir, { id: "nofile", report: "", failReason: "Claude exited 3 times" }), "Claude exited 3 times");
  fs.writeFileSync(reportFile(dir, "blank"), "   \n");
  assert.equal(goalReport(dir, { id: "blank", report: "stored" }), "stored", "an empty file falls back");

  // A live step: report-<id>.txt is absent while report-<id>.step-<session>.txt streams.
  fs.writeFileSync(path.join(dir, "report-live.step-s1.txt"), "half-written report\n");
  assert.equal(goalReport(dir, { id: "live", report: "" }), "half-written report", "the running step's file stands in");

  // Newest step file wins (by mtime), older ones lose.
  fs.writeFileSync(path.join(dir, "report-live.step-s2.txt"), "older step text\n");
  const older = new Date(Date.now() - 60e3), newer = new Date();
  fs.utimesSync(path.join(dir, "report-live.step-s2.txt"), older, older);
  fs.utimesSync(path.join(dir, "report-live.step-s1.txt"), newer, newer);
  assert.equal(goalReport(dir, { id: "live", report: "" }), "half-written report", "newest step file by mtime");

  // A step file holding only a connectivity error is skipped, not reported.
  fs.writeFileSync(path.join(dir, "report-neterr.step-e1.txt"), "API Error: Can't reach the API server (EAI_AGAIN)\n");
  assert.equal(goalReport(dir, { id: "neterr", report: "stored copy" }), "stored copy", "a network-error step file is never the report");

  // An ordinary report that merely mentions EAI_AGAIN in prose IS used.
  const prose = ["Step report.", "We retried the flaky fetch after an EAI_AGAIN blip.", "All green now.", ...Array.from({ length: 8 }, (_, i) => `Detail line ${i}.`)].join("\n");
  fs.writeFileSync(path.join(dir, "report-prose.step-p1.txt"), prose + "\n");
  assert.equal(goalReport(dir, { id: "prose", report: "" }), prose, "prose mentioning EAI_AGAIN is a report, not an error");

  // The main file still wins over any step files.
  fs.writeFileSync(path.join(dir, "report-main.step-z1.txt"), "step text that must lose\n");
  fs.writeFileSync(reportFile(dir, "main"), "final report\n");
  assert.equal(goalReport(dir, { id: "main", report: "" }), "final report", "report-<id>.txt beats the step files");
  fs.writeFileSync(reportFile(dir, "main"), "   \n");
  assert.equal(goalReport(dir, { id: "main", report: "" }), "step text that must lose", "an empty main file falls back to the step file");

  // Step files of other goals, and non-step names, never leak in.
  fs.writeFileSync(path.join(dir, "report-other.step-x1.txt"), "other goal's step\n");
  fs.writeFileSync(path.join(dir, "report-leak.step-x1.txt.bak"), "not a step file\n");
  assert.equal(goalReport(dir, { id: "leak", report: "mine" }), "mine", "suffix must be .txt");

  // A crafted id never reaches outside the state dir.
  fs.writeFileSync(path.join(path.dirname(dir), "report-..secret.txt"), "secret");
  fs.writeFileSync(path.join(path.dirname(dir), "report-..secret.step-s.txt"), "secret step");
  for (const id of ["../x", "a/b", "..", "", "a".repeat(65)]) assert.equal(goalReport(dir, { id, report: "safe" }), "safe", JSON.stringify(id));
  fs.rmSync(path.join(path.dirname(dir), "report-..secret.txt"), { force: true });
  fs.rmSync(path.join(path.dirname(dir), "report-..secret.step-s.txt"), { force: true });
  for (const g of [null, undefined, "x", 3, {}]) assert.equal(goalReport(dir, g), "", JSON.stringify(g));
  assert.equal(goalReport(dir, { id: "nofile", report: 5, failReason: {} }), "", "wrong types give nothing, never a crash");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("constance-report: tests passed");
