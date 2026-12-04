import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";
import { reportFile, saveReport } from "./constance-report.mjs";

const stateDir = makeScratchDir("constance-report-save-state-");
const fakeHome = makeScratchDir("constance-report-save-home-");
assert.ok(stateDir, "state scratch dir");
assert.ok(fakeHome, "fake HOME scratch dir");
process.env.HOME = fakeHome;

try {
  assert.equal(saveReport(stateDir, "goal-1618", "  Goal failed: test reason\n"), true);
  assert.equal(fs.readFileSync(reportFile(stateDir, "goal-1618"), "utf8"), "  Goal failed: test reason\n");
  assert.equal(saveReport(stateDir, "goal-1618", "   \n"), false, "empty text is skipped");
  assert.equal(fs.readFileSync(reportFile(stateDir, "goal-1618"), "utf8"), "  Goal failed: test reason\n", "empty save preserves prior report");
  assert.equal(saveReport(stateDir, "../escape", "bad"), false, "invalid ids never name files");
  assert.equal(saveReport("/missing/constance-report-save-dir", "goal-1618", "lost"), false, "I/O errors never throw");

  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const source = fs.readFileSync(path.join(root, "bin", "constance-driverloop.mjs"), "utf8");
  const failedCall = source.indexOf("saveReport(store.dir, g.id, failedReport);");
  const failedUpdate = source.indexOf('store.update((s) => { s.goal.status = "failed"');
  assert.ok(failedCall >= 0, "failed path calls saveReport");
  assert.ok(failedUpdate >= 0, "failed status update exists");
  assert.ok(failedCall < failedUpdate, "saveReport is called before the failed status update");

  const rebuiltCall = source.indexOf("saveReport(store.dir, g.id, report);");
  const doneUpdate = source.indexOf('store.update((s) => { s.goal.status = "done"');
  assert.ok(rebuiltCall >= 0, "rebuilt done report calls saveReport");
  assert.ok(doneUpdate >= 0, "done status update exists");
  assert.ok(rebuiltCall < doneUpdate, "saveReport is called before the done status update");
} finally {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(fakeHome, { recursive: true, force: true });
}

console.log("constance-report-save: tests passed");
