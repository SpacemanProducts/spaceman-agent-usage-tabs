// Constance: did a finished worker run actually refuse, or just fail?
// A run that exits non-zero (or exits with no done file at all) sometimes ends
// at a wall the agent itself reported: a paywall ("Upgrade to Pro"), an
// exhausted quota ("free-usage-exhausted", "hit your ... limit") or a rate
// limit ("429", "too many requests"). detectRefusal() reads the run's log tail
// and names which wall it hit, plus when the agent said it lifts (`until`,
// epoch ms, null when it stated no readable time).
// Pure: the caller injects the log text, exit code and done-file flag; nothing
// here reads a file, a clock (unless `now` is omitted) or the network.
//
// Eligibility: only a run that FAILED or exited without a done file is ever
// judged — a done file means the agent finished its own way, and exit code 0
// is a clean exit even when the log still contains scary words (a diff that
// mentions "quota" is not a refusal).
//
// Kilo runs emit `kilo run --format json` events (bin/kilo-free.mjs reads the
// same stream): a refusal arrives as a JSON error event whose message carries
// the provider's wording. Those error-event payloads are scanned first, ahead
// of the raw log, so the API's own sentence wins over anything else on screen.

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;

// First match wins inside each group; groups are tried in this order, so a
// paywall beats a quota word and a quota word beats a bare rate-limit mention
// (Grok's 429 carries "free-usage-exhausted" — that is a quota wall, not a
// transient throttle).
const GROUPS = [
  {
    kind: "refusal",
    re: /upgrade to pro|upgrade your plan|upgrade to a (?:pro|paid) plan|paywall|requires? a paid plan/i,
    why: "The agent refused the job: its output asks for a plan upgrade",
  },
  {
    kind: "quota",
    re: /free[- ]usage[- ]exhausted|\bquota\b|hit your\b[^\n]{0,120}?\blimit\b|usage limit|out of (?:credits|quota|usage)|limit reached/i,
    why: "The agent's usage quota or limit is exhausted",
  },
  {
    kind: "rate-limit",
    re: /rate[- ]?limit(?:s|ed|ing)?\b|\b429\b|too many requests|throttl/i,
    why: "The agent was rate limited",
  },
];

// "resets at 14:30", "resets 5:50pm", "resets at 5pm", "try again in 5
// minutes", "retry in 90 seconds", "Retry-After: 120" -> epoch ms, or null.
function statedUntil(text, now) {
  const s = String(text || "");
  let m = /\bresets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(s);
  if (m) {
    let h = +m[1];
    const mi = m[2] ? +m[2] : 0;
    const ap = (m[3] || "").toLowerCase();
    if (ap) {
      if (h < 1 || h > 12) h = -1;
      else {
        if (ap === "pm" && h < 12) h += 12;
        if (ap === "am" && h === 12) h = 0;
      }
    }
    if (h >= 0 && h <= 23 && mi <= 59) {
      const d = new Date(now);
      d.setHours(h, mi, 0, 0);
      let t = d.getTime();
      if (t <= now) t += DAY; // a stated time already past means the next one
      return t;
    }
  }
  m = /\b(?:try again|retry|wait|resets?)\s+in\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i.exec(s);
  if (m) {
    const n = +m[1];
    const u = m[2].toLowerCase();
    const ms = u.startsWith("h") ? n * HOUR : u.startsWith("m") ? n * MIN : n * 1000;
    return now + ms;
  }
  m = /\bretry[- ]after\b[^\d]{0,20}(\d+)/i.exec(s);
  if (m) return now + (+m[1]) * 1000;
  return null;
}

// Depth of a JSON fragment's open {/[ brackets, ignoring string contents —
// same tolerant-doc trick as bin/kilo-free.mjs costCheck().
function braceDepth(s) {
  let depth = 0, str = false, esc = false;
  for (const ch of s) {
    if (str) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') str = false;
    } else if (ch === '"') str = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return str ? null : depth;
}

function* records(obj) {
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    yield cur;
    const kids = Object.values(cur).filter((v) => v && typeof v === "object");
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

// Every parsed JSON doc in the log (one event per line, or a pretty-printed
// doc spanning lines), tolerant of junk lines like costCheck() is.
function* jsonDocs(text) {
  let buf = "";
  for (const line of String(text || "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (!buf || t[0] === "{" || t[0] === "[") buf = t;
    else buf += "\n" + t;
    let doc;
    try { doc = JSON.parse(buf); } catch {
      const depth = braceDepth(buf);
      if (depth === null || depth <= 0) buf = "";
      continue;
    }
    buf = "";
    yield doc;
  }
}

// The message payloads of kilo/opencode-style error events: {type:"error"}
// docs and any node carrying an `error` field (message.error, part.error...).
// Stringified so the pattern regexes see the provider's wording verbatim.
function* errorEventTexts(text) {
  for (const doc of jsonDocs(text)) {
    for (const r of records(doc)) {
      if (r.type === "error" && r.error != null) yield JSON.stringify(r.error);
      else if (r.error && typeof r.error === "object") yield JSON.stringify(r.error);
      else if (typeof r.error === "string" && r.error) yield r.error;
    }
  }
}

// A worker's ordinary messages talk about quotas, rate limits and 429s all the
// time (this project is about them), so a bare mention proves nothing. In plain
// log text only an error-shaped line near the END of the run counts: one that
// opens with the wall's own wording, or opens as an error and names a wall.
const TAIL_LINES = 5;
const WALL = [
  "upgrade to pro", "upgrade your plan", "upgrade to a (?:pro|paid) plan", "paywall", "requires? a paid plan",
  "(?:subscription:)?free[- ]usage[- ]exhausted", "insufficient quota",
  "quota (?:exceeded|exhausted|hit|reached)",
  "(?:you(?:'|\u2019)?ve |you have )?(?:hit|reached|exceeded) your\\b.{0,120}?\\blimit",
  "(?:claude (?:ai )?)?usage limit (?:reached|exceeded|hit)", "limit reached",
  "out of (?:credits|quota|usage)",
  "rate[- ]?limit(?:ed| hit| exceeded| reached| error)?(?=\\s*(?:$|[,;:.!(\\u00b7\\u2014-]))",
  "too many requests", "429 too many requests",
  "HTTP(?:/[\\d.]+)? 429", "status(?: code)?:? 429", "throttl(?:ed|ing)",
].join("|");
// A bare 429 counts only as the first thing on its line (never "file.mjs:429").
const OPENS_WITH_WALL = new RegExp(`^(?:${WALL}|429(?=\\s*(?:$|[,;:\\u2014-])))`, "i");
const OPENS_AS_ERROR = /^(?:\[[^\]]{0,40}\]\s*)?(?:(?:api|stream|http|fatal|provider|request)\s+)?(?:error|fatal)\b/i;
const NAMES_WALL = new RegExp(WALL, "i");

// The end of the log from its first error-shaped wall line, or "".
function wallTail(raw) {
  const lines = String(raw).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-TAIL_LINES);
  const i = lines.findIndex((l) => {
    const t = l.replace(/^[^A-Za-z0-9\[]+/, "");
    return OPENS_WITH_WALL.test(t) || (OPENS_AS_ERROR.test(t) && NAMES_WALL.test(t));
  });
  return i < 0 ? "" : lines.slice(i).join("\n");
}

const snippet = (s) => String(s || "").replace(/\s+/g, " ").trim().replace(/\.+$/, "").slice(0, 80);

// agent: the worker's id ("kilo", "devin", ...); accepted for callers that
// already have it — the patterns are agent-agnostic on purpose.
// logTail: the run's captured output (stdout+stderr, or kilo's JSON stream).
// { exitCode, doneFile, now }: exitCode null/undefined means "not recorded";
// doneFile truthy means the agent finished its own way. `now` is injectable
// for tests; it only affects the `until` computation.
// -> null, or { kind: 'refusal'|'quota'|'rate-limit', reason, until }.
export function detectRefusal(agent, logTail, { exitCode, doneFile, now = Date.now() } = {}) {
  if (doneFile) return null;
  const code = exitCode == null || exitCode === "" ? null : Number(exitCode);
  if (code === 0) return null; // a clean exit is never a refusal
  const raw = String(logTail ?? "");
  if (!raw.trim()) return null;
  // Error-event payloads first (the provider's own wording), then the log's
  // closing error lines, never the whole log.
  const tail = wallTail(raw);
  const chunks = [...errorEventTexts(raw), tail];
  for (const chunk of chunks) {
    for (const g of GROUPS) {
      const m = g.re.exec(chunk);
      if (!m) continue;
      const hit = snippet(m[0]);
      return {
        kind: g.kind,
        reason: `${g.why} ("${hit}").`,
        until: statedUntil(chunk, now) ?? statedUntil(tail, now),
      };
    }
  }
  return null;
}
