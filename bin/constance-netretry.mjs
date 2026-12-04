// Network-failure handling for Constance's brain runs (goal 1.65). A step whose
// output is a connectivity error — "API Error: Can't reach the API server
// (EAI_AGAIN)", a fetch failure, a reset socket — is not a bad step: the driver
// retries it with backoff instead of counting it toward the three-failure
// limit. And because that error text must never become the goal's report,
// rebuildReport() assembles a plain final report from the handoff (checklist
// states included), the job log and the commits when the brain's own report
// couldn't be written.

// Lines that are unambiguously connectivity failures: Node/undici errno codes
// and the exact phrases the agent CLIs print. Ordinary report text that merely
// mentions networks or the word "error" matches none of these — note there is
// deliberately no bare "network error"/"connection error" here: those phrases
// appear in ordinary prose ("recovered after the network error"), so they are
// only counted on lines that look like an error message (ERR_LINE below).
const NET_RES = [
  /\bEAI_AGAIN\b/i,
  /\bENOTFOUND\b/i,
  /\bECONNRESET\b/i,
  /\bECONNREFUSED\b/i,
  /\bETIMEDOUT\b/i,
  /\bECONNABORTED\b/i,
  /\bENETUNREACH\b/i,
  /\bEHOSTUNREACH\b/i,
  /\bEAI_NONAME\b/i,
  /\bENETDOWN\b/i,
  /\bENETRESET\b/i,
  /\bEHOSTDOWN\b/i,
  /can'?t reach the api server/i,
  /\bfetch failed\b/i,
  /\bfailed to fetch\b/i,
  /socket hang up/i,
  /\bnetwork (?:unreachable|timeout)\b/i,
];

// The softer "connection error"-style signals only count on a line that opens
// like an error message ("API Error: ...", "Error: ..."): "API Error:
// Connection error." is Claude Code's connectivity failure, while "we fixed
// the connection error in the pool" is an ordinary report line.
const CONN_PHRASE = /\bconnection (?:error|refused|reset|timed ?out|aborted)\b/i;
const NET_WORD = /\b(?:connection|connect|network|socket|dns|fetch|reach|unresolved|econn|enotfound|etimedout|eai_again|ehostunreach|enetunreach)\b/i;
const NET_FAIL = /\b(?:failed|timed? ?out|timeout|refused|reset|unreachable|hang up|cannot|can't|could not|unable|denied|aborted)\b/i;
const NET_STRONG = /\b(?:unreachable|refused|reset|timed? ?out|timeout|econn\w*|enotfound|etimedout|eai_again|ehostunreach|enetunreach|socket hang up|fetch failed|failed to fetch|cannot reach|can't reach|could not reach|unable to reach)\b/i;

// A connectivity failure is a SHORT error message, not prose: the CLI's error
// is a one- or two-liner. Without this gate a real report that mentions
// EAI_AGAIN or ECONNREFUSED ("Fixed: retry on EAI_AGAIN", a review quoting the
// bug) would be retried and then failed as a network error.
const NET_MAX_LINES = 6;
const NET_MAX_CHARS = 1500;

// Lines that open like an error message: "API Error: ...", "Error: ...",
// "error: ...", "TypeError: ...", "FetchError: ...", or undici's
// "request to <url> failed, ...". A bare "Error"/"Errors" word is not enough
// ("Errors were found in the parser" is a report line).
const ERR_OPEN = /^\s*(?:api\s+errors?\b|errors?\s*:|typeerror\b|fetcherror\b)/i;
const REQ_FAIL = /^\s*request to\b[\s\S]*\bfailed\b/i;

// The line names a connectivity failure (hard patterns, or the softer
// connection phrases anywhere in it).
const netSignal = (line) =>
  NET_RES.some((re) => re.test(line)) ||
  NET_STRONG.test(line) ||
  CONN_PHRASE.test(line) ||
  (NET_WORD.test(line) && NET_FAIL.test(line));

// "Just the errno/phrase itself": with no error prefix a line still counts
// when nothing but the failure and its immediate context is on it — an errno
// code ("EAI_AGAIN", "ECONNREFUSED"), a getaddrinfo lookup, a syscall+errno
// line ("connect ECONNREFUSED 127.0.0.1:443"), or one of the CLI's bare
// phrases ("fetch failed", "socket hang up", "Can't reach the API server").
// Any ordinary word makes it prose, not an error line.
const ERRNO_TOK = /^(?:econn\w*|enotfound|etimedout|eai_\w+|enet\w*|ehost\w+)$/i;
const HOSTISH_TOK = /[0-9.:/@]/;
const TECH_WORDS = new Set(("error errors err errno code failed failure failures timeout timed out refused reset unreachable aborted hang up socket network connection connect disconnected connectivity fetch request response http https get post put delete head options undici node internal syscall os system stack trace exception reason host hostname address addr url uri port path status getaddrinfo lookup resolve dns read write send recv can't reach api server client upstream downstream proxy gateway to from by at on in of the a an is was were be been has have had do does did will would could should may might must can cannot unable not no nor but yet so if then than as per via off down over under between into about against during before after again further once here there when where why how what which who whom this that these those it its we you they he she i me him her us them my your his our their all any both each few more most other some such own same too very much many well new old first last next high low long short big small good bad best better right true false real sure free full open close whole possible already always often never really perhaps maybe almost quite rather enough instead else either neither whether because since until unless also still just only now").split(" "));
const bareErrorLine = (line) => {
  if (!netSignal(line)) return false;
  const toks = line.toLowerCase().replace(/[^a-z0-9_.:/@'_-]+/g, " ").split(/\s+/).filter(Boolean);
  return toks.length > 0 && toks.every((t) => ERRNO_TOK.test(t) || HOSTISH_TOK.test(t) || TECH_WORDS.has(t));
};

// True when the text is a brain run's connectivity failure: the whole output
// is short (the CLI's error is a one- or two-liner) AND some line looks like
// an error message naming a connectivity failure. A bare "API Error"/"Error"
// prefix is never enough — rate-limit and quota errors share it.
export function isNetworkError(text) {
  const s = String(text ?? "").trim();
  if (!s) return false;
  const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length > NET_MAX_LINES || s.length > NET_MAX_CHARS) return false;
  return lines.some((line) =>
    (ERR_OPEN.test(line) || REQ_FAIL.test(line)) ? netSignal(line) : bareErrorLine(line));
}

export const NET_BACKOFF_BASE_MS = 15_000;
export const NET_BACKOFF_CAP_MS = 10 * 60_000;

// Exponential backoff for network retry `attempt` (1-based): base * 2^(n-1),
// capped. base/cap are injectable for tests.
export function backoffMs(attempt, { base = NET_BACKOFF_BASE_MS, cap = NET_BACKOFF_CAP_MS } = {}) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(cap, base * 2 ** (n - 1));
}

const asLines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n"))
  .map((l) => {
    if (typeof l === "string") return l.trim();
    if (l && typeof l === "object") return [l.kind, l.text ?? l.summary ?? l.message].filter((x) => typeof x === "string" && x.trim()).join(": ").trim();
    return String(l ?? "").trim();
  })
  .filter(Boolean);

// A plain final report for a goal whose brain never got to write one: it opens
// by saying it was rebuilt, then carries the handoff (whose checklist states
// are the goal's own record), the recent job-log lines and the commits since
// the goal started. `jobLog` takes log-entry objects ({kind, text}) or lines;
// `commits` takes lines or one string.
export function rebuildReport({ handoffText = "", jobLog = [], commits = [] } = {}) {
  const logLines = asLines(jobLog).slice(-80);
  const commitLines = asLines(commits).slice(-60);
  const handoff = String(handoffText ?? "").trim();
  return [
    "Final report rebuilt by Constance: the brain's own report couldn't be written (its last run died on a network error), so this report is rebuilt from the handoff, the job log and the commits.",
    "",
    "== Handoff ==",
    handoff || "(no handoff recorded)",
    "",
    "== Job log ==",
    ...(logLines.length ? logLines : ["(no log lines)"]),
    "",
    "== Commits since the goal started ==",
    ...(commitLines.length ? commitLines : ["(none)"]),
  ].join("\n");
}
