// Constance's productivity report: report() prints the fixed-layout plain-text
// page (goal, copy slots vs baseline, work, leverage vs the 10M target, stuck
// false alarms, last-5-goals comparison, top fixes, follow-ups) with
// "not available" for missing numbers and a hard 59-line cap. reportFor()
// assembles the same inputs from a state dir; the CLI prints it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-prod-home-"));
process.env.HOME = home;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-prod-"));

const { report, reportFor, MAX_LINES, BASELINE, TARGET_PER_PCT } = await import("./constance-prodreport.mjs");
const CLI = fileURLToPath(new URL("./constance-prodreport.mjs", import.meta.url));

const lines = (t) => t.split("\n");

// ------------------------------------------------------------ full record
const rec = {
  goal: { id: "g-1", text: "Fix the guard\nwith newlines" },
  outcome: "done", startedAt: 1_000, finishedAt: 1_000 + 3 * 3600e3 + 5 * 60e3,
  jobs: 14, sentBack: 2, tokens: 87_300_000,
  perPct: 8_700_000, spentPct: 12.3,
  copies: { slots: 10, filledPct: 62, avgRunning: 6.2, idleMinutes: 123.4,
    idleByCause: { held: 40, "queue empty": 30, "in review": 20, paused: 10, other: 23.4 } },
  stuckFalseAlarms: 1, stuckFlags: 3,
};
const compare = Array.from({ length: 6 }, (_, i) => ({
  id: `old-${i}`, text: `earlier goal ${i}`, startedAt: i * 10, finishedAt: i * 10 + 3600e3,
  jobs: 8 + i, sentBack: i, tokens: 10e6 + i, perPct: 2e6,
}));
const t = report(rec, compare, ["fix a", "fix b", "fix c", "fix d"], ["owner item 1", { text: "owner item 2" }]);
assert.ok(t.includes("Constance productivity report"));
assert.ok(t.includes('Goal g-1 "Fix the guard with newlines"'), "newlines collapse to one line");
assert.ok(t.includes("done · took 3h 5m"), t);
assert.ok(t.includes(`baseline ${BASELINE.filledPct}% filled · ${BASELINE.avgRunning} of ${BASELINE.slots} running`));
assert.ok(t.includes("filled: 62%"));
assert.ok(t.includes("avg running: 6.2 of 10 running"));
assert.ok(t.includes("idle: 123.4 slot-min"));
assert.ok(t.includes("idle by cause: held 40m"), "causes sorted, minutes formatted");
assert.ok(t.includes("+1 more"), "5 causes -> 4 shown + overflow");
assert.ok(t.includes("jobs: 14 · rate: 4.5/h"), "14 jobs in 3h5m -> 4.5/h");
assert.ok(t.includes("sent back: 2 (14%)"));
assert.ok(t.includes("tokens: 87M"), "fmtTokens rounds 87.3M to 87M");
assert.ok(t.includes(`tokens per 1% of session: 8.7M (target ${TARGET_PER_PCT / 1e6}M)`));
assert.ok(t.includes("session window spent: 12.3%"));
assert.ok(t.includes("all Claude use on the account"), "the other-Claude-use caveat is always printed");
assert.ok(t.includes("stuck false alarms: 1 of 3 flags"));
assert.ok(t.includes("vs the last 5 goals"));
const goalLines = lines(t).filter((l) => l.startsWith("- old-"));
assert.equal(goalLines.length, 5, "only the first 5 compare records print");
assert.ok(goalLines[0].includes("old-0") && !t.includes("old-5"), "6th compare record dropped");
assert.ok(goalLines[0].includes("8 jobs") && goalLines[0].includes("2M/1%"), goalLines[0]);
assert.ok(t.includes("avg:"), "compare average line printed");
assert.ok(t.includes("Top fixes:") && t.includes("1. fix a") && t.includes("3. fix c") && !t.includes("fix d"), "top 3 fixes only");
assert.ok(t.includes("Follow-ups:") && t.includes("- owner item 1") && t.includes("- owner item 2"));
assert.ok(lines(t).length <= MAX_LINES && lines(t).length < 60, `${lines(t).length} lines`);

// ------------------------------------------------------- missing numbers
const bare = report({});
assert.ok(bare.includes("Goal ?"));
assert.ok(bare.includes("filled: not available"));
assert.ok(bare.includes("idle by cause: not available"));
assert.ok(bare.includes("jobs: not available"));
assert.ok(bare.includes("tokens: not available"));
assert.ok(bare.includes("tokens per 1% of session: not available"));
assert.ok(bare.includes("stuck false alarms: not available"));
assert.ok(bare.includes("vs the last 5 goals: none recorded."));
assert.ok(bare.includes("Top fixes: none."));
assert.ok(bare.includes("Follow-ups: none."));
assert.ok(bare.includes("all Claude use on the account"), "note prints even with no data");

// Flat copies fields and history-record-shaped input also work.
const flat = report({ id: "h1", text: "hist goal", jobs: 3, sentBack: 1, tokens: 2e6,
  leverage: { perPct: 4e6 }, copies: undefined, filledPct: 50, avgRunning: 5, slots: 10, idleMinutes: 7 });
assert.ok(flat.includes("filled: 50%") && flat.includes("4M (target 10M)"), flat);

// ------------------------------------------- line cap with hostile inputs
const hostile = report(
  { goal: { id: "x".repeat(500), text: "y".repeat(500) + "\n".repeat(3) + "z".repeat(500) },
    copies: { idleByCause: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`cause-${i}-` + "c".repeat(200), i])) } },
  Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, text: "q".repeat(300) })),
  Array.from({ length: 50 }, (_, i) => "f".repeat(300) + i),
  Array.from({ length: 50 }, (_, i) => "u".repeat(300) + i));
assert.ok(lines(hostile).length <= MAX_LINES, `${lines(hostile).length} lines with hostile input`);
assert.ok(lines(hostile).every((l) => !l.includes("\n")), "no embedded newlines");

// ------------------------------------------------------------- state dir
const stateDir = path.join(dir, "state");
fs.mkdirSync(stateDir, { recursive: true });
const w = (name, data) => fs.writeFileSync(path.join(stateDir, name), data);
const hist = [
  { id: "g9", text: "Ninth goal", dir: "/p", startedAt: 10_000, finishedAt: 20_000, status: "done", outcome: "done",
    jobs: 6, merged: 5, sentBack: 1, tokens: 5_000_000, leverage: { perPct: null, spentPct: 5 }, needsOwner: "" },
  ...Array.from({ length: 5 }, (_, i) => ({ id: `g${8 - i}`, text: `Goal ${8 - i}`, startedAt: (9 - i) * 10_000,
    finishedAt: (9 - i) * 10_000 + 5_000, status: "done", outcome: "done", jobs: 4, sentBack: 0,
    tokens: 2_000_000, leverage: { perPct: 1_500_000 } })),
];
w("history.jsonl", hist.map((r) => JSON.stringify(r)).join("\n") + "\n");
w("jobs.json", JSON.stringify({
  goal: { id: "g9", text: "Ninth goal", dir: "/p", status: "done", startedAt: 10_000, finishedAt: 20_000 },
  jobs: [
    { id: 1, goal: "g9", agent: "devin", status: "accepted", startedAt: 11_000, finishedAt: 15_000, tokens: { n: 3_000_000 } },
    { id: 2, goal: "g9", agent: "grok", status: "sent back", startedAt: 11_500, finishedAt: 14_000, tokens: 1_000_000 },
    { id: 3, goal: "g9", agent: "devin", status: "accepted", startedAt: 12_000, finishedAt: 18_000, tokens: { n: 1_000_000 } },
  ], next: 4, guards: {},
}));
w("log.jsonl", [
  { at: 11_000, kind: "handoff", job: 1 },
  { at: 12_000, kind: "route", step: "review", model: "claude-opus-4-6" },
  { at: 13_000, kind: "stuck", job: 2, text: "looks stuck" },
  { at: 14_000, kind: "takeover", job: 2, text: "Opus took over automatically (it looked stuck)" },
  { at: 15_000, kind: "stuck", job: 3, text: "looks stuck" },
].map((l) => JSON.stringify(l)).join("\n") + "\n");
w("ratio-samples.jsonl", [
  { at: 10_000, copiesRunning: 2 }, { at: 12_000, copiesRunning: 8 },
  { at: 15_000, copiesRunning: 8 }, { at: 18_000, copiesRunning: 3 }, { at: 20_000, copiesRunning: 10 },
].map((l) => JSON.stringify(l)).join("\n") + "\n");
w("leverage.jsonl", [
  { at: 10_000, used: 0.10 }, { at: 15_000, used: 0.15 }, { at: 20_000, used: 0.20 },
].map((l) => JSON.stringify(l)).join("\n") + "\n");

const rep = reportFor(stateDir);
assert.ok(rep.includes('Goal g9 "Ninth goal"'), rep);
assert.ok(rep.includes("vs the last 5 goals"), "five older goals compared");
assert.ok(rep.includes("g8"), "newest older goal first");
assert.ok(rep.includes("stuck false alarms: 1 of 2 flags"), "job 2 was taken over, job 3 was not");
assert.ok(rep.includes("Top fixes:"), "idle + Opus-review + send-back fixes expected");
assert.ok(lines(rep).length <= MAX_LINES);

// A specific goalId picks that history record; an unknown one fails.
const rep8 = reportFor(stateDir, "g8");
assert.ok(rep8.includes('Goal g8 "Goal 8"'), rep8);
assert.throws(() => reportFor(stateDir, "nope"), /no goal nope/);

// The CLI entry prints the same report.
const cli = spawnSync(process.execPath, [CLI, stateDir, "g9"], { encoding: "utf8" });
assert.equal(cli.status, 0, cli.stderr);
assert.ok(cli.stdout.includes("Constance productivity report") && cli.stdout.includes('Goal g9 "Ninth goal"'), cli.stdout);
const cliBad = spawnSync(process.execPath, [CLI, stateDir, "nope"], { encoding: "utf8" });
assert.equal(cliBad.status, 1);
assert.match(cliBad.stderr, /no goal nope/);
const cliUsage = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
assert.equal(cliUsage.status, 2);

fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-prodreport: tests passed");
