// Constance's self-improvement module: improvePrompt builds the read-only
// prompt, parseFixes reads 'FIX n: number | gain | change' lines back (max 3,
// tolerant), save writes improve-<goalId>.json, followUp says which fixes
// were done and whether their number moved — "got worse" / "not available".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { improvePrompt, parseFixes, save, readImprove, improveFile, recordNumbers, followUp } from "./constance-selfimprove.mjs";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "constance-selfimprove-home-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-selfimprove-"));

const record = {
  goalId: "g1",
  at: 1234567890,
  numbers: {
    "accepted-rate": { value: 0.62, unit: "%", better: "up" },
    "tokens-per-job": { value: 12000, better: "down" },
    "jobs-done": 4,
  },
};

// recordNumbers reads the numbers map plus shaped top-level fields, never meta.
const nums = recordNumbers(record);
assert.deepEqual(Object.keys(nums).sort(), ["accepted-rate", "jobs-done", "tokens-per-job"]);
assert.equal(nums["accepted-rate"].value, 0.62);
assert.equal(nums["tokens-per-job"].better, "down");
assert.equal(nums["jobs-done"].value, 4);
assert.equal(nums["jobs-done"].better, null, "unspecified better stays null");
assert.ok(!("at" in nums) && !("goalId" in nums), "meta fields are not numbers");
assert.deepEqual(recordNumbers(null), {});
assert.deepEqual(recordNumbers("x"), {});

// improvePrompt: read-only, lists every number with its better direction,
// shows the previous value when compare is a record, and states the FIX format.
const prev = { numbers: { "accepted-rate": { value: 0.5 }, "tokens-per-job": { value: 20000, better: "down" } } };
const prompt = improvePrompt(record, prev);
assert.ok(prompt.includes("read-only") || prompt.includes("Read-only"), "prompt says read-only");
assert.ok(prompt.includes("accepted-rate: 0.62 %"), "number listed with unit");
assert.ok(prompt.includes("better when it goes down"), "down-better direction shown");
assert.ok(prompt.includes("was 0.5"), "previous value shown from compare record");
assert.ok(prompt.includes("FIX n: <number name> | <expected gain> | <what to change>"), "exact FIX format stated");
assert.ok(prompt.includes("NO FIXES"), "escape hatch stated");
// compare as a plain direction map also works.
const p2 = improvePrompt({ numbers: { speed: 3 } }, { direction: { speed: "down" } });
assert.ok(p2.includes("speed: 3 (better when it goes down)"), "direction map honored");
const p3 = improvePrompt({ numbers: { speed: 3 } }, { speed: "lower" });
assert.ok(p3.includes("better when it goes down"), "plain map honored");
assert.ok(improvePrompt({}, null).includes("(no numbers recorded)"), "empty record handled");

// parseFixes: the documented format, tolerant of spacing/case/extra pipes.
const report = [
  "Some preamble the agent wrote.",
  "FIX 1: accepted-rate | +10% | split review batches",
  "fix: 2 : tokens-per-job | -30% | reuse worktrees | keep .git read-only",
  "FIX: 3: jobs-done | +2 | queue smaller tasks",
  "FIX 4: ignored | over the cap | dropped",
  "FIX 2: accepted-rate | dup n | dropped",
  "not a fix line",
  "FIX x: bad | n | dropped",
  "FIX 9: onlytwo | fields",
].join("\n");
const fixes = parseFixes(report);
assert.equal(fixes.length, 3, "max 3 fixes kept");
assert.deepEqual(fixes[0], { n: 1, number: "accepted-rate", gain: "+10%", change: "split review batches" });
assert.deepEqual(fixes[1], { n: 2, number: "tokens-per-job", gain: "-30%", change: "reuse worktrees | keep .git read-only" }, "extra pipes stay in change");
assert.deepEqual(fixes[2], { n: 3, number: "jobs-done", gain: "+2", change: "queue smaller tasks" });
assert.deepEqual(parseFixes(""), []);
assert.deepEqual(parseFixes(null), []);
assert.deepEqual(parseFixes("NO FIXES"), []);
// n need not be 1..3 sequentially; duplicates keep the first.
assert.deepEqual(parseFixes("FIX 7: a | g | c\nFIX 7: a | g2 | c2").length, 1);

// save + readImprove round-trip to improve-<goalId>.json.
const file = save(dir, "g1", fixes);
assert.equal(file, improveFile(dir, "g1"));
assert.ok(file.endsWith(path.join("improve-g1.json")), "file named improve-<goalId>.json");
const saved = JSON.parse(fs.readFileSync(file, "utf8"));
assert.equal(saved.goalId, "g1");
assert.deepEqual(saved.fixes, fixes);
assert.deepEqual(readImprove(dir, "g1"), fixes);
assert.deepEqual(readImprove(dir, "nope"), [], "missing file -> []");
fs.writeFileSync(improveFile(dir, "bad"), "{oops", "utf8");
assert.deepEqual(readImprove(dir, "bad"), [], "broken file -> []");
// goalId is sanitized for the filename.
save(dir, "a/b c", []);
assert.ok(fs.existsSync(improveFile(dir, "a/b c")));
assert.ok(!fs.existsSync(path.join(dir, "improve-a/b c.json")), "no path traversal");

// followUp: done-ness from done:true / doneIds / top-level done list; movement
// judged against the better direction; missing numbers say "not available".
const prevRecord = { numbers: { "accepted-rate": { value: 50, unit: "%", better: "up" }, "tokens-per-job": { value: 20000, better: "down" }, "jobs-done": { value: 3 } } };
const newRecord = { numbers: { "accepted-rate": { value: 62, unit: "%", better: "up" }, "tokens-per-job": { value: 24000, better: "down" }, "jobs-done": { value: 3 } } };
const prevFixes = [
  { n: 1, number: "accepted-rate", gain: "+10%", change: "split review batches", done: true },
  { n: 2, number: "tokens-per-job", gain: "-30%", change: "reuse worktrees", doneIds: ["job-9"] },
  { n: 3, number: "jobs-done", gain: "+2", change: "queue smaller tasks" },
  { n: 4, number: "ghost", gain: "?", change: "x", done: true },
];
const lines = followUp(prevFixes, prevRecord, newRecord);
assert.equal(lines.length, 3, "only the top 3 fixes get lines");
assert.match(lines[0], /Fix 1 \(accepted-rate\): done; accepted-rate 50 % -> 62 % \(improved\)\./);
assert.match(lines[1], /Fix 2 \(tokens-per-job\): done; tokens-per-job 20000 -> 24000 \(got worse\)\./, "down-better number rising is 'got worse'");
assert.match(lines[2], /Fix 3 \(jobs-done\): not done; jobs-done unchanged at 3\./);

// Missing numbers on either side -> "not available".
const miss = followUp([{ n: 1, number: "ghost", gain: "g", change: "c", done: true }], prevRecord, newRecord);
assert.match(miss[0], /not available/);
const miss2 = followUp([{ n: 1, number: "accepted-rate", gain: "g", change: "c", done: true }], { numbers: {} }, newRecord);
assert.match(miss2[0], /not available/);
// A fix not done still reports its number movement honestly.
const notDone = followUp([{ n: 1, number: "accepted-rate", gain: "g", change: "c" }], prevRecord, newRecord);
assert.match(notDone[0], /not done; accepted-rate .*improved/);
// Top-level done list (the saved { fixes, done } shape) marks by n or name.
const shaped = followUp({ fixes: prevFixes.slice(0, 2), done: [1, "tokens-per-job"] }, prevRecord, newRecord);
assert.match(shaped[0], /: done;/);
assert.match(shaped[1], /: done;/);
assert.equal(followUp([], prevRecord, newRecord).length, 0);
assert.equal(followUp(null, prevRecord, newRecord).length, 0);
// Case-insensitive number-name match.
const ci = followUp([{ n: 1, number: "Accepted-Rate", gain: "g", change: "c", done: true }], prevRecord, newRecord);
assert.match(ci[0], /improved/);

fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(process.env.HOME, { recursive: true, force: true });
console.log("constance-selfimprove: tests passed");
