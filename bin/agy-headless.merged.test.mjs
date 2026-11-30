import assert from "node:assert/strict";
import { judgeResult } from "./agy-headless.mjs";

// judgeResult with merged:true: stdout IS the merged log (stdout+stderr
// shared one fd). The result is still the LAST JSON object, but every byte
// outside that object's text span counts as stderr text for the denial and
// wall checks. Pure function — no home, CLI or network needed.

const OK = '{"status":"success","text":"done","usage":{"input_tokens":10,"output_tokens":5}}';
const DENIAL = "Permission denied: approval was not granted";

// (a) A denial line BEFORE the result JSON at exit 0 -> ok false, denied true.
let r = judgeResult({ code: 0, stdout: `${DENIAL}\n${OK}`, stderr: "", merged: true });
assert.equal(r.ok, false);
assert.equal(r.denied, true);
assert.equal(r.status, "success");

// (b) The same denial line AFTER the JSON -> denied true.
r = judgeResult({ code: 0, stdout: `${OK}\n${DENIAL}`, stderr: "", merged: true });
assert.equal(r.ok, false);
assert.equal(r.denied, true);
assert.equal(r.status, "success");

// (c) Denial wording only INSIDE the JSON's answer field on a success ->
//     ok true, denied false (the object's own text never counts).
r = judgeResult({
  code: 0,
  stdout: '{"status":"success","text":"the tool call was denied because approval was not granted"}',
  stderr: "",
  merged: true,
});
assert.equal(r.ok, true);
assert.equal(r.denied, false);
assert.equal(r.wall, false);

// (d) Quota/limit wording outside the JSON -> wall true (counts as stderr).
r = judgeResult({ code: 0, stdout: `agy: RESOURCE_EXHAUSTED quota exceeded\n${OK}`, stderr: "", merged: true });
assert.equal(r.wall, true);
assert.equal(r.ok, true); // denial did not fire, status is success

// (e) merged absent: a denial line in stdout outside the JSON does NOT set
//     denied (old behaviour); a denial on stderr still does.
r = judgeResult({ code: 0, stdout: `${DENIAL}\n${OK}`, stderr: "" });
assert.equal(r.denied, false);
assert.equal(r.ok, true);
r = judgeResult({ code: 0, stdout: OK, stderr: DENIAL });
assert.equal(r.denied, true);
assert.equal(r.ok, false);

// (f) merged log with no JSON at all -> ok false.
r = judgeResult({ code: 0, stdout: "agy: starting\njust prose, no result", stderr: "", merged: true });
assert.equal(r.ok, false);
assert.equal(r.status, "error");
assert.ok(r.why.includes("no JSON"), `why was: ${r.why}`);

console.log("agy-headless.merged: all tests passed");
