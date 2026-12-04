// constance-netretry.test.mjs — the network-failure helpers behind the
// driver loop's retry-and-rebuild path (goal 1.65): isNetworkError must catch
// real connectivity failures and must NOT fire on ordinary report text that
// merely mentions networks or the word "error"; backoffMs is exponential with
// a cap; rebuildReport assembles a plain final report from the handoff, the
// job log and the commits.
import assert from "node:assert/strict";
import { isNetworkError, backoffMs, rebuildReport } from "./constance-netretry.mjs";

// ---- isNetworkError: the real failures it must catch
for (const t of [
  "API Error: Can't reach the API server (EAI_AGAIN)",
  "API Error: Can't reach the API server (ENOTFOUND)",
  "Error: connect ECONNREFUSED 127.0.0.1:443",
  "Error: read ECONNRESET",
  "Error: connect ETIMEDOUT 142.250.72.14:443",
  "fetch failed",
  "TypeError: fetch failed",
  "socket hang up",
  "API Error: Connection error.",
  "API Error: Connection timed out",
  "getaddrinfo ENOTFOUND api.example.com",
  "request to https://api.example.com failed, reason: connect ETIMEDOUT",
  "API Error: Request timed out",
  "API Error: DNS resolution failed",
  "API Error: Network request failed",
  "Error: Connection refused by host",
  "Error: socket hang up",
  "Error: getaddrinfo ENOTFOUND api.anthropic.com",
]) assert.equal(isNetworkError(t), true, `should match: ${t}`);

// The error can sit inside a longer run output.
assert.equal(isNetworkError("step started\nAPI Error: Can't reach the API server (EAI_AGAIN)\nexit 1"), true);

// ---- isNetworkError: ordinary report text must NOT match
for (const t of [
  "",
  "   \n  ",
  "Report: done. The network layer was refactored and error handling improved.",
  "1. fixed the parser\n2. ran the tests: every error case passes\n3. updated the changelog",
  "We added retries for flaky endpoints; the network code is much better now.",
  "This goal had nothing to do with connectivity; the error was a typo in the template.",
  "The API returned an error page, so I fixed the URL.",
  "Server error 500 from the staging deploy — retried and it passed.",
  "API Error: 429 rate limit exceeded — not a network failure.",
  "we documented the socket errno list in the runbook",
  "connection between the two modules was unclear",
  "the request failed validation, not the network",
  "Report: recovered after the network error.",
  "we fixed the connection error in the pool module",
  "Error: the build failed on a missing import",
  "Errors were found in the network config parser",
  // A short success report that mentions an errno in prose is not an error
  // line: it does not open like one and it is not just the errno/phrase.
  "Done: added retry for EAI_AGAIN errors in the driver.",
  "Fixed: retry on EAI_AGAIN",
  // A review JSON quoting the error is prose around it, not the error itself.
  '{"verdict":"approved","notes":"run printed API Error: Can\'t reach the API server (EAI_AGAIN) then recovered"}',
  "Review summary: the worker's last run printed 'API Error: Can't reach the API server (EAI_AGAIN)' before recovering; verdict: approve.",
  // A real multi-paragraph report mentioning the errnos and the CLI's own
  // phrase in prose is far longer than the one- or two-line CLI error, so the
  // length gate alone rejects it.
  [
    "Final report",
    "",
    "1. Fixed the flaky collector: it now retries on EAI_AGAIN and ECONNREFUSED instead of failing the step.",
    "2. The driver treats 'API Error: Can\'t reach the API server' as a network failure and backs off.",
    "3. Added bin/constance-netretry.mjs with isNetworkError, backoffMs and rebuildReport.",
    "4. Tests cover the retry path end to end in a scratch world.",
    "5. Changelog updated; no credentials touched.",
    "Done.",
  ].join("\n"),
]) assert.equal(isNetworkError(t), false, `should NOT match: ${JSON.stringify(t)}`);

// ---- backoffMs: exponential, capped, injectable
assert.equal(backoffMs(1), 15_000);
assert.equal(backoffMs(2), 30_000);
assert.equal(backoffMs(3), 60_000);
assert.equal(backoffMs(4), 120_000);
assert.equal(backoffMs(5), 240_000);
assert.equal(backoffMs(6), 480_000);
assert.equal(backoffMs(7), 600_000, "capped at 10 minutes");
assert.equal(backoffMs(20), 600_000);
assert.equal(backoffMs(0), 15_000, "attempts below 1 count as 1");
assert.equal(backoffMs("x"), 15_000);
assert.equal(backoffMs(2, { base: 100, cap: 150 }), 150, "custom base and cap");
assert.equal(backoffMs(3, { base: 1000, cap: 5000 }), 4000);
assert.equal(backoffMs(4, { base: 1000, cap: 5000 }), 5000);

// ---- rebuildReport: rebuilt line first, then handoff, job log, commits
{
  const r = rebuildReport({
    handoffText: "# Handoff\n1. [done] add the thing",
    jobLog: [{ kind: "note", text: "job 4 merged" }, { kind: "step", text: "plan step" }],
    commits: ["abc1234 add the thing", "def5678 fix the tests"],
  });
  const lines = r.split("\n");
  assert.match(lines[0], /rebuilt/i, "first line says it was rebuilt");
  assert.match(lines[0], /network error/i);
  assert.ok(r.includes("# Handoff\n1. [done] add the thing"), "handoff text carried");
  assert.ok(r.includes("note: job 4 merged"), "log entries render as kind: text");
  assert.ok(r.includes("step: plan step"));
  assert.ok(r.includes("abc1234 add the thing"), "commits carried");
  assert.ok(r.indexOf("Handoff") < r.indexOf("Job log") && r.indexOf("Job log") < r.indexOf("Commits"), "sections in order");
}
// jobLog as plain lines and commits as one string both work.
{
  const r = rebuildReport({ handoffText: "", jobLog: "line one\nline two", commits: "aaa one\nbbb two" });
  assert.ok(r.includes("line one") && r.includes("line two"));
  assert.ok(r.includes("aaa one") && r.includes("bbb two"));
  assert.ok(r.includes("(no handoff recorded)"), "empty handoff gets a placeholder");
}
// Nothing at all still produces a sane report.
{
  const r = rebuildReport();
  assert.match(r.split("\n")[0], /rebuilt/i);
  assert.ok(r.includes("(no log lines)") && r.includes("(none)"));
}
// Caps: a huge log keeps only the tail.
{
  const r = rebuildReport({ jobLog: Array.from({ length: 200 }, (_, i) => `entry ${i}`) });
  assert.ok(r.includes("entry 199"));
  assert.ok(!r.includes("entry 0\n"), "old log lines are cut");
}

console.log("constance-netretry.test.mjs: ok");
