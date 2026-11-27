// Deeper edge-case pass on bin/constance-selfimprove.mjs (the free-Devin
// self-improvement loop: improvePrompt / parseFixes / save+readImprove /
// followUp). Complements constance-selfimprove.test.mjs, which covers the
// happy path. This file covers what it doesn't:
//
//   - malformed productivity-*.json files and improve-*.json files
//   - fewer than 5 earlier goals feeding the compare record
//   - a number that got worse being reported as worse (and the places it isn't)
//   - the top-3 output cap holding (and where raw fix fields can break it)
// Productivity files go through bin/constance-productivity.mjs (lastN /
// productivityFile), the module that owns that shape. Tests pinning SUSPECTED
// BUGS assert the current behaviour and say so; nothing edits the modules.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { improvePrompt, parseFixes, save, readImprove, improveFile, followUp } from "./constance-selfimprove.mjs";
import { lastN, productivityFile, save as saveProductivity } from "./constance-productivity.mjs";

let tmp;
try { tmp = fs.mkdtempSync(path.join("/var/tmp", "selfimprove-deep-")); }
catch { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "selfimprove-deep-")); }
for (const d of ["home", "state", "state2"]) fs.mkdirSync(path.join(tmp, d), { recursive: true });
process.env.HOME = path.join(tmp, "home");
process.env.XDG_STATE_HOME = path.join(tmp, "state");

// ------------------------------------------- malformed productivity files
// lastN skips files that don't parse or aren't objects; parseable-but-empty
// objects still count ({} isn't "broken").
const pdir = path.join(tmp, "state");
const prod = (id, at, extra = {}) => ({ goalId: id, at, jobsPerHour: 2, jobsSentBack: 1, ...extra });
fs.writeFileSync(productivityFile(pdir, "corrupt"), "{oops", "utf8");
for (const [id, body] of [["array", "[]"], ["string", '"text"'], ["null", "null"]])
  fs.writeFileSync(productivityFile(pdir, id), body, "utf8");
for (let i = 1; i <= 6; i++) saveProductivity(pdir, prod(`g${i}`, i * 1000, { jobsPerHour: i }));
const five = lastN(pdir, 5);
assert.equal(five.length, 5, "lastN caps at n=5 and skips the four malformed files");
assert.deepEqual(five.map((r) => r.goalId), ["g6", "g5", "g4", "g3", "g2"], "newest `at` first");
assert.equal(lastN(pdir, 0).length, 0, "n=0 -> []");

// Fewer than 5 earlier goals: a dir with 2 valid records plus junk yields 2,
// and that short list still feeds improvePrompt as a single compare record.
const pdir2 = path.join(tmp, "state2");
fs.writeFileSync(productivityFile(pdir2, "junk"), "not json", "utf8");
saveProductivity(pdir2, prod("old", 1000, { jobsPerHour: 1.5 }));
saveProductivity(pdir2, prod("new", 2000, { jobsPerHour: 3 }));
const earlier = lastN(pdir2, 5);
assert.equal(earlier.length, 2, "fewer than 5 earlier goals -> just those records");
const prompt = improvePrompt(prod("cur", 3000, { jobsPerHour: 4 }), earlier[0]);
assert.ok(prompt.includes("jobsPerHour: 4"), "flat productivity field is a number");
assert.ok(prompt.includes("was 3"), "previous goal's value shown from the compare record");
assert.ok(!prompt.includes("was 1.5"), "only the chosen compare record's value shows");
// compare as the lastN ARRAY (not a single record) reads no previous values —
// numEntry can't index an array by name. Pinned: callers must pass [0].
assert.ok(!improvePrompt(prod("c", 1, { jobsPerHour: 4 }), earlier).includes("was"),
  "array compare shows no 'was' values (quirk, pinned)");

// ------------------------------------------- malformed improve files
const idir = path.join(tmp, "improve");
fs.mkdirSync(idir, { recursive: true });
for (const [id, body] of [["arr", "[]"], ["str", '"x"'], ["num", "5"], ["fixstr", '{"fixes":"nope"}'],
  ["fixnull", '{"fixes":null}'], ["emptyobj", "{}"]]) {
  fs.writeFileSync(improveFile(idir, id), body, "utf8");
  assert.deepEqual(readImprove(idir, id), [], `${id}: malformed file -> []`);
}
// A fixes array passes through verbatim, non-object entries included.
fs.writeFileSync(improveFile(idir, "mix"), '{"fixes":[1,"a",{"n":1,"number":"x"}]}', "utf8");
assert.deepEqual(readImprove(idir, "mix"), [1, "a", { n: 1, number: "x" }]);
// save() round-trips through the same reader even for odd payloads.
save(idir, "odd", "not-an-array");
assert.deepEqual(readImprove(idir, "odd"), [], "save coerces non-array fixes to []");

// ------------------------------------------- worse is reported as worse
const prevR = { numbers: { rate: { value: 10, better: "up" }, waste: { value: 8, better: "down" } } };
const newR = { numbers: { rate: { value: 4, better: "up" }, waste: { value: 3, better: "down" } } };
const w = followUp([
  { n: 1, number: "rate", gain: "g", change: "c", done: true },
  { n: 2, number: "waste", gain: "g", change: "c", done: true },
], prevR, newR);
assert.match(w[0], /rate 10 -> 4 \(got worse\)/, "up-better number falling is 'got worse'");
assert.match(w[1], /waste 8 -> 3 \(improved\)/, "down-better number falling is 'improved'");

// BUG (pinned, reported): the saved done list is normalized with normName but
// fixDone compares the RAW f.number against it, so a done entry that differs
// only by case never marks the fix done. Fix: topDone.has(normName(f.number))
// at bin/constance-selfimprove.mjs:161.
const doneCase = followUp({ fixes: [{ n: 1, number: "Accepted-Rate", gain: "g", change: "c" }], done: ["accepted-rate"] },
  { numbers: { "accepted-rate": { value: 1 } } }, { numbers: { "accepted-rate": { value: 2 } } });
assert.match(doneCase[0], /not done/, "BUG: case-differing done name is missed");

// BUG (pinned, reported): f.number / f.n go into the label unsanitized, so a
// newline in a fix's number name splits one 'line' into two — the output can
// exceed its stated cap when joined. Fix: strip [\r\n] in the label at
// bin/constance-selfimprove.mjs:202.
const injected = followUp([{ n: 1, number: "a\nb", gain: "g", change: "c" }], {}, {});
assert.ok(injected[0].includes("\n"), "BUG: newline in number name survives into output");

// BUG (pinned, reported): flat productivity records carry no `better`, so
// betterOf defaults every metric to "up" — jobsSentBack 2 -> 5 (worse for a
// lower-is-better count) reports '(improved)'. If the pipeline feeds
// constance-productivity records straight in, lower-better verdicts invert.
// Fix: carry the METRICS directions (bin/constance-productivity.mjs:186) into
// the record or the compare argument. bin/constance-selfimprove.mjs:74.
const flat = followUp([{ n: 1, number: "jobsSentBack", gain: "g", change: "c", done: true }],
  { jobsSentBack: 2 }, { jobsSentBack: 5 });
assert.match(flat[0], /\(improved\)/, "BUG: lower-better flat metric rising reads 'improved'");

// ------------------------------------------- the top-3 cap
const many = Array.from({ length: 6 }, (_, i) => `FIX ${i + 1}: num${i} | gain | change ${i}`);
assert.equal(parseFixes(many.join("\n")).length, 3, "parseFixes keeps at most 3");
const sixFixes = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, number: `n${i}`, gain: "g", change: "c" }));
const fuLines = followUp(sixFixes, { numbers: {} }, { numbers: {} });
assert.equal(fuLines.length, 3, "followUp emits at most 3 lines");
assert.ok(fuLines.every((l) => !l.includes("\n")), "each emitted line is a single line");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("constance-selfimprove.deep: all tests passed");
