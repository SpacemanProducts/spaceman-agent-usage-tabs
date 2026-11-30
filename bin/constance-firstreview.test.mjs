// First-review module: riskOf() flags sandbox/guard/pacing/credential/merge
// touches in files or diff; reviewPrompt() builds the read-only VERDICT
// prompt; parseVerdict() reads "VERDICT: PASS|FAIL" off the first line;
// route() sends anything risky, failed, disputed or unclear to the lead.
import assert from "node:assert/strict";
import { riskOf, reviewPrompt, parseVerdict, route } from "./constance-firstreview.mjs";

// riskOf: each risky area fires on a file path or on the diff text.
const clean = riskOf({ id: 1 }, ["src/foo.js"], "+++ b/src/foo.js\n+hello\n");
assert.deepEqual(clean, { risky: false, why: [] });

const sandbox = riskOf({}, ["bin/constance-sandbox.mjs"], "");
assert.equal(sandbox.risky, true);
assert.deepEqual(sandbox.why, ["file bin/constance-sandbox.mjs touches sandbox"]);

const bwrapDiff = riskOf({}, [], "diff --git a/x b/x\n+bwrap --unshare-all\n");
assert.deepEqual(bwrapDiff.why, ["diff touches sandbox"]);

const guard = riskOf({}, ["bin/constance-guard.mjs", "bin/constance-git.mjs"], "");
assert.equal(guard.risky, true);
assert.ok(guard.why.some((w) => w.includes("security/guard")), "guard + git files both flag security/guard");

const pacing = riskOf({}, ["bin/constance-pace.mjs"], "also mentions limits and pause");
assert.ok(pacing.why.includes("file bin/constance-pace.mjs touches limits/pacing"));
assert.ok(pacing.why.includes("diff touches limits/pacing"));

const creds = riskOf({}, ["bin/oauth-login.mjs"], "uses the keyring token store");
assert.ok(creds.why.some((w) => w.includes("credentials")));

const merging = riskOf({}, ["bin/constance-selfmerge.mjs"], "runs git revert on conflict");
assert.ok(merging.why.some((w) => w.includes("merging")));

// launch/jobs: the plumbing that launches and manages jobs is always lead review.
for (const f of [
  "bin/constance-levels.mjs",
  "bin/constance-levels-cli.mjs",
  "bin/constance-jobs.mjs",
  "bin/constance-handouts.mjs",
  "bin/constance-agents.mjs",
  "bin/constance-worktree.mjs",
  "bin/constance-brain.mjs",
  "bin/constance-firstrun.mjs",
  "bin/constance-instances.mjs",
  "bin/constance-pool.mjs",
  "bin/settings-set.mjs",
]) {
  const r = riskOf({}, [f], "");
  assert.equal(r.risky, true, `${f} is risky`);
  assert.ok(r.why.some((w) => w.includes("launch/jobs")), `${f} flags launch/jobs`);
}
for (const f of ["docs/x.md", "PanelFoo.qml"]) {
  const r = riskOf({}, [f], "");
  assert.equal(r.risky, false, `${f} is not risky`);
}

// changedFiles/diffText fall back to job fields when args are omitted.
const fromJob = riskOf({ changedFiles: ["bin/constance-wall.mjs"], diff: "mentions autoland" });
assert.equal(fromJob.risky, true);
assert.ok(fromJob.why.some((w) => w.includes("limits/pacing")));
assert.ok(fromJob.why.some((w) => w.includes("merging")));

// reviewPrompt: read-only contract, first line exactly VERDICT: PASS|FAIL.
const prompt = reviewPrompt({ id: 7, agent: "devin", task: "fix the widget" }, "+++ b/w.js\n+x", "did the thing");
assert.ok(prompt.includes("READ-ONLY"), "tells the reviewer not to change anything");
assert.ok(prompt.includes("VERDICT: PASS") && prompt.includes("VERDICT: FAIL"), "verdict contract");
assert.ok(prompt.includes("FIRST line exactly"), "first-line contract");
assert.ok(prompt.includes("Task: fix the widget"));
assert.ok(prompt.includes("Agent's report:") && prompt.includes("did the thing"));
assert.ok(prompt.includes("+++ b/w.js"));
const big = reviewPrompt({ id: 1, task: "t".repeat(600) }, "d".repeat(9000), "r".repeat(3000));
assert.ok(big.includes("t".repeat(499) + "…"), "task clipped to 500");
assert.ok(big.includes("d".repeat(7999) + "…"), "diff clipped to 8000");
assert.ok(big.includes("r".repeat(1999) + "…"), "report clipped to 2000");

// parseVerdict: exact first-line verdicts, everything else unclear.
assert.deepEqual(parseVerdict("VERDICT: PASS\nlooks fine\n"), { verdict: "pass", reasons: ["looks fine"] });
assert.deepEqual(parseVerdict("VERDICT: FAIL\nbroke the tests\nmissing edge case"), { verdict: "fail", reasons: ["broke the tests", "missing edge case"] });
assert.deepEqual(parseVerdict("verdict: pass\nlowercase ok"), { verdict: "pass", reasons: ["lowercase ok"] });
assert.equal(parseVerdict("VERDICT: PASS extra words\n").verdict, "pass", "trailing text after PASS allowed");
assert.equal(parseVerdict("\n\nVERDICT: FAIL\nreason").verdict, "fail", "leading blank lines skipped");
assert.equal(parseVerdict("I think it passes, VERDICT: PASS\n").verdict, "unclear", "verdict not on first line");
assert.equal(parseVerdict("VERDICT: MAYBE\n").verdict, "unclear");
assert.equal(parseVerdict("").verdict, "unclear");
assert.equal(parseVerdict(null).verdict, "unclear");
const unclear = parseVerdict("no idea\nsome rambling");
assert.deepEqual(unclear, { verdict: "unclear", reasons: ["no idea", "some rambling"] });

// route: only a clean pass on a clean job auto-accepts.
assert.equal(route({ risky: false, verdict: "pass", jobStatus: "merged", agentClaimedPass: true }), "auto-accept");
assert.equal(route({ risky: false, verdict: "pass", jobStatus: "finished" }), "auto-accept", "agent claim optional");
assert.equal(route({ risky: true, verdict: "pass", jobStatus: "merged" }), "lead", "risky always goes to lead");
assert.equal(route({ risky: false, verdict: "pass", jobStatus: "failed" }), "lead", "failed job");
assert.equal(route({ risky: false, verdict: "pass", jobStatus: "error" }), "lead");
assert.equal(route({ risky: false, verdict: "fail", jobStatus: "merged" }), "lead", "disputed: reviewer fails");
assert.equal(route({ risky: false, verdict: "unclear", jobStatus: "merged" }), "lead", "disputed: unclear");
assert.equal(route({ risky: false, verdict: undefined, jobStatus: "merged" }), "lead", "no verdict is disputed");
assert.equal(route({ risky: false, verdict: "pass", jobStatus: "merged", agentClaimedPass: false }), "lead", "reviewer disagrees with agent");
assert.equal(route(), "lead", "empty input is conservative");

console.log("constance-firstreview: tests passed");
