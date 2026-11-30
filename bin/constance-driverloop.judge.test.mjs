// judgeBrainRun (bin/constance-driverloop.mjs) judges one brain run's report:
// only antigravity runs are judged — every other brain returns null because
// its exit code alone is the verdict. An antigravity run goes through
// judgeResult (bin/agy-headless.mjs): exit 0 prose fails with "no JSON result
// object on stdout", JSON status success is ok with its text, denied/error
// statuses fail naming the status, and any non-zero exit fails.
import assert from "node:assert/strict";
import { judgeBrainRun } from "./constance-driverloop.mjs";

// Non-antigravity brains are never judged.
for (const agent of ["claude", "grok"]) {
  assert.equal(judgeBrainRun(agent, 0, '{"status":"success","text":"hi"}'), null, `${agent} exit 0`);
  assert.equal(judgeBrainRun(agent, 1, "garbage"), null, `${agent} exit 1`);
}

// Exit 0 with plain prose: no JSON result object.
let r = judgeBrainRun("antigravity", 0, "I finished the task and everything looks good.");
assert.equal(r.ok, false);
assert.match(r.why, /no JSON result object on stdout/);

// Exit 0 with empty stdout: same failure.
r = judgeBrainRun("antigravity", 0, "");
assert.equal(r.ok, false);
assert.match(r.why, /no JSON result object on stdout/);

// Exit 0 with a success result object: ok, text carried through.
r = judgeBrainRun("antigravity", 0, '{"status":"success","text":"hi"}');
assert.equal(r.ok, true);
assert.equal(r.text, "hi");

// Bad statuses fail and name the status.
for (const status of ["denied", "error"]) {
  r = judgeBrainRun("antigravity", 0, JSON.stringify({ status, text: "nope" }));
  assert.equal(r.ok, false, `status ${status}`);
  assert.match(r.why, new RegExp(`agy reported status "${status}"`), `status ${status} why`);
}

// A non-zero exit always fails, whatever stdout says.
r = judgeBrainRun("antigravity", 2, '{"status":"success","text":"hi"}');
assert.equal(r.ok, false);
assert.match(r.why, /exit code 2/);

console.log("constance-driverloop.judge: tests passed");
