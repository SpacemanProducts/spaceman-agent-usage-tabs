// Constance's job log: one JSON-lines record per delegated job in her state
// folder (job-log.jsonl), with the launch command recorded safely — the prompt
// text is replaced by a size marker and token-like values are redacted, so the
// log can be exported and read without leaking prompts or credentials.
//
// jobRecord(job, launch) builds the record from a jobs.json entry plus the
// launch shape ({ cmd, env, cwd, sandboxLevel, model } — sandboxLaunch's
// result plus the spawn cwd; a bare argv array also works). appendRecord
// appends one line and never throws. finishRecord appends a second {kind:
// "finish"} line carrying how the job ended; readLog folds each finish line
// into its launch record (launch fields win for command/sandboxLevel/model;
// the finish line fills filesTouched/finishedAt/status/review). exportLog
// renders the records back as jsonl or csv, optionally only those started at
// or after `since` (ms epoch, Date, or a date string).
// Pure functions with injected paths — tests run against a mktemp state dir.
import fs from "node:fs";
import path from "node:path";

export const JOB_LOG_FILE = "job-log.jsonl";

const CSV_COLUMNS = ["id", "agent", "model", "sandboxLevel", "command", "cwd", "filesAllowed", "filesTouched", "startedAt", "finishedAt", "status", "review"];

const isStr = (v) => typeof v === "string";
const numOrNull = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const listOrEmpty = (v) => (Array.isArray(v) ? v : []);

// Token-shaped strings that must never land in the log: well-known key
// prefixes, JWTs, and name=value / --flag value secret assignments. `keep`
// marks patterns whose capture groups (the key/flag name and its separator)
// stay visible while only the secret value is masked.
const TOKEN_PATTERNS = [
  { re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },                                // OpenAI/Anthropic-style keys
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },              // GitHub tokens
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },                          // Slack
  { re: /\bAKIA[0-9A-Z]{16}\b/g },                                      // AWS access key id
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g }, // JWT
  { re: /\b(api[_-]?key|apikey|access[_-]?key|secret[_-]?key|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|authorization|bearer)(\s*[=:]\s*["']?)[^\s"']+/gi, keep: true },
  { re: /(--[A-Za-z0-9-]*(?:key|token|secret|password|passwd)[A-Za-z0-9-]*)(\s+)[^\s-][^\s]*/g, keep: true },
];

export function redactTokens(text) {
  let s = String(text ?? "");
  for (const { re, keep } of TOKEN_PATTERNS) {
    s = s.replace(re, (...args) => {
      if (keep) {
        // args: match, ...groups, offset, string — the last two are not groups.
        const groups = args.slice(1, -2);
        return `${groups[0]}${groups[1]}<redacted>`;
      }
      return "<redacted>";
    });
  }
  return s;
}

// argv elements that are themselves a secret flag ("--api-key", "--token"…)
// mean the NEXT element is the secret value: mask it whole.
const SECRET_FLAG = /^--[A-Za-z0-9-]*(?:key|token|secret|password|passwd)[A-Za-z0-9-]*$/i;

const LONG_ARG = 400;

// The argv with the prompt swapped for "<prompt: N chars>" and tokens redacted.
function safeArgv(argv, prompt) {
  const marker = prompt ? `<prompt: ${prompt.length} chars>` : null;
  const out = [];
  let hideNext = false;
  for (const a of listOrEmpty(argv)) {
    let s = String(a ?? "");
    if (hideNext) { out.push("<redacted>"); hideNext = false; continue; }
    if (marker && s === prompt) { out.push(marker); continue; }
    if (marker && s.includes(prompt)) s = s.split(prompt).join(marker);
    // Safety net when the job carries no prompt: any very long argument is
    // prompt-like text, never logged in full.
    if (s.length > LONG_ARG) { out.push(`<text: ${s.length} chars>`); continue; }
    s = redactTokens(s);
    if (SECRET_FLAG.test(s)) hideNext = true;
    out.push(s);
  }
  return out;
}

// One job-log record. `launch` is the sandboxLaunch/spawn shape ({ cmd, env,
// cwd, sandboxLevel, model }); a bare argv array is accepted too. Model comes
// only from the data (job.model, then launch.model) — never guessed: "unknown"
// when neither carries it. sandboxLevel defaults to "strict" (today every
// worker runs in the full sandbox).
export function jobRecord(job, launch = {}) {
  const j = job && typeof job === "object" ? job : {};
  const l = launch && typeof launch === "object" ? launch : {};
  const argv = Array.isArray(launch) ? launch : (Array.isArray(l.cmd) ? l.cmd : (Array.isArray(l.argv) ? l.argv : []));
  const prompt = isStr(j.prompt) ? j.prompt : "";
  const model = j.model ?? l.model ?? null;
  return {
    id: j.id ?? null,
    agent: j.agent || "unknown",
    model: model == null || model === "" ? "unknown" : String(model),
    sandboxLevel: l.sandboxLevel || "strict",
    command: safeArgv(argv, prompt),
    cwd: l.cwd || j.worktree || j.dir || null,
    filesAllowed: listOrEmpty(j.files).map(String),
    filesTouched: listOrEmpty(j.filesTouched ?? j.touched).map(String),
    startedAt: numOrNull(j.startedAt),
    finishedAt: numOrNull(j.finishedAt),
    status: j.status || "unknown",
    review: j.review ?? j.verdict ?? null,
  };
}

export function logFile(stateDir) {
  return path.join(stateDir, JOB_LOG_FILE);
}

// Append one record as a JSON line. Never throws: returns null on success or
// a plain error string when the write failed.
export function appendRecord(stateDir, record) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.appendFileSync(logFile(stateDir), JSON.stringify(record) + "\n");
    return null;
  } catch (e) {
    return `could not append to ${JOB_LOG_FILE}: ${e && e.message ? e.message : e}`;
  }
}

const FINISH_MAX_FILES = 200;

// Append the job's finish line: {kind:"finish", jobId, status, filesTouched,
// finishedAt, review}. filesTouched is an array of repo-relative path strings,
// capped at 200 and token-redacted like everything else that lands in the
// log. Never throws — same contract as appendRecord.
export function finishRecord(stateDir, { jobId, id, status, filesTouched, finishedAt, review } = {}) {
  return appendRecord(stateDir, {
    kind: "finish",
    jobId: jobId ?? id ?? null,
    status: status == null ? null : String(status),
    filesTouched: listOrEmpty(filesTouched).slice(0, FINISH_MAX_FILES).map((p) => redactTokens(String(p))),
    finishedAt: numOrNull(finishedAt),
    review: review ?? null,
  });
}

// A finish value counts as "carried" only when it says something: null,
// undefined, "" and an empty filesTouched list leave the launch record's own
// field alone.
function finishFills(key, v) {
  if (v == null || v === "") return false;
  if (Array.isArray(v) && v.length === 0) return false;
  return true;
}

// Fold one finish line into a launch record. Only the four finish-owned keys
// can change; everything else (command, sandboxLevel, model, cwd, …) stays
// exactly what the launch line recorded.
function mergeFinish(launch, finish) {
  const out = { ...launch };
  for (const k of ["filesTouched", "finishedAt", "status", "review"]) {
    if (finishFills(k, finish[k])) out[k] = finish[k];
  }
  return out;
}

// All records, oldest first, with each job's finish line folded into its
// launch record. Bad lines are skipped and counted; a missing or unreadable
// file is an empty log, not an error. Finish lines with no matching launch
// record are kept as their own records so nothing recorded is lost.
export function readLog(stateDir) {
  let text;
  try { text = fs.readFileSync(logFile(stateDir), "utf8"); } catch { return { records: [], skipped: 0 }; }
  const launches = [];
  const finishes = new Map(); // jobId -> finish lines, in file order
  const keyless = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { skipped++; continue; }
    if (!r || typeof r !== "object" || Array.isArray(r)) { skipped++; continue; }
    if (r.kind === "finish") {
      const key = r.jobId ?? r.id ?? null;
      if (key == null) { keyless.push(r); continue; }
      // Ids match as strings: a launch line's numeric id 7 and a finish line's "7" are one job.
      const k = String(key);
      if (!finishes.has(k)) finishes.set(k, []);
      finishes.get(k).push(r);
    } else {
      launches.push(r);
    }
  }
  const records = launches.map((l) => {
    const list = l.id == null ? null : finishes.get(String(l.id));
    return list ? list.reduce(mergeFinish, l) : l;
  });
  const launched = new Set(launches.filter((l) => l.id != null).map((l) => String(l.id)));
  for (const [key, list] of finishes) if (!launched.has(key)) records.push(...list);
  records.push(...keyless);
  return { records, skipped };
}

// `since` as epoch ms: a number, a Date, or a string Date.parse understands.
// Anything unparseable means no lower bound.
function sinceMs(since) {
  if (since == null || since === "") return null;
  if (since instanceof Date) { const t = since.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof since === "number") return Number.isFinite(since) ? since : null;
  const t = Date.parse(String(since));
  return Number.isFinite(t) ? t : null;
}

const csvCell = (v) => {
  if (v == null) return '""';
  const s = Array.isArray(v) || (v && typeof v === "object") ? JSON.stringify(v) : String(v);
  return `"${s.replace(/"/g, '""')}"`;
};

function toCsv(records) {
  const head = CSV_COLUMNS.map(csvCell).join(",");
  const rows = records.map((r) => CSV_COLUMNS.map((c) => csvCell(r[c])).join(","));
  return [head, ...rows].join("\n") + "\n";
}

// The whole log as one string: "jsonl" (one record per line) or "csv" (a
// quoted header row, then one row per record). `since` keeps only records
// whose startedAt is at or after it; records with no readable start time are
// dropped when a bound is given.
export function exportLog(stateDir, { format = "jsonl", since = null } = {}) {
  const bound = sinceMs(since);
  let records = readLog(stateDir).records;
  if (bound !== null) records = records.filter((r) => numOrNull(r.startedAt) !== null && numOrNull(r.startedAt) >= bound);
  if (format === "csv") return toCsv(records);
  return records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : "");
}
