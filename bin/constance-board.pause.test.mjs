// bin/constance-board.pause.test.mjs — pauseNote (the Now line's one calm
// agent-pause sentence, from bin/constance-pauses.mjs) and the board's 'refused'
// job label: a refused job names its wall's reason, is never "" on a missing or
// expired pause, and is not counted as open work or awaiting review.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pauseNote, jobStatus, cards, nowLine } from "./constance-board.mjs";
import { pauseAgent } from "./constance-pauses.mjs";
import { checklist } from "./constance-checklist.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-board-pause-"));
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const MIN = 60e3;

try {
  // ---- pauseNote: an active pause names the agent and its reason.
  pauseAgent(dir, "devin", { reason: "Upgrade to Pro", until: NOW + 30 * MIN, now: NOW });
  const line = pauseNote(dir, NOW);
  assert.match(line, /Devin paused: said Upgrade to Pro; tries again at \d{2}:\d{2}\./);

  // Several pauses: the soonest-expiring one still speaks (pauseLine's rule).
  pauseAgent(dir, "grok", { until: NOW + 10 * MIN, now: NOW });
  assert.match(pauseNote(dir, NOW), /^Grok paused; tries again at /);

  // ---- pauseNote: an expired pause and a missing dir are silence.
  const expiredDir = path.join(dir, "expired");
  fs.mkdirSync(expiredDir);
  pauseAgent(expiredDir, "devin", { reason: "old wall", until: NOW - MIN, now: NOW - 2 * MIN });
  assert.equal(pauseNote(expiredDir, NOW), "", "a pause past its until says nothing");
  const missing = path.join(dir, "does-not-exist");
  assert.equal(pauseNote(missing, NOW), "", "a missing state dir says nothing");
  // A path that isn't a directory at all never throws either.
  const notDir = path.join(dir, "a-file");
  fs.writeFileSync(notDir, "x");
  assert.doesNotThrow(() => pauseNote(notDir, NOW));
  assert.equal(pauseNote(notDir, NOW), "");

  // ---- refused jobs: the label carries the wall's reason.
  const reason = "The agent's usage quota or limit is exhausted (\"quota\").";
  const refused = { id: 5, agent: "devin", status: "refused", refusal: { kind: "quota", reason, until: null }, summary: "partial work" };
  assert.equal(jobStatus(refused), `refused: ${reason}`);
  assert.equal(jobStatus({ status: "refused" }), "refused", "no refusal record -> plain 'refused'");
  assert.equal(jobStatus({ status: "refused", refusal: { reason: "  " } }), "refused", "a blank reason -> plain 'refused'");

  // The card renders the same label.
  const card = cards({ jobs: [refused] }).find((c) => c.key === "job-5");
  assert.equal(card.status, `refused: ${reason}`);

  // Not open work, not awaiting review: the Now line and the checklist ignore it.
  const goal = { id: "g", status: "running", text: "Ship the thing." };
  assert.equal(nowLine({ goal, jobs: [refused] }), "Constance is planning.");
  const cl = checklist(goal, [refused]);
  assert.equal(cl.items[0].state, "todo", "a refused job leaves its item untouched");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("constance-board.pause: ok");
