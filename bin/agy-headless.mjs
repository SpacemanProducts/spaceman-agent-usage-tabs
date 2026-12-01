// Antigravity headless run helper for Constance worker jobs.
// agy's installed flags (verified in .constance/cli-help.txt):
//   -p/--print, --output-format text|json|stream-json,
//   --print-timeout <duration, 0 waits forever>,
//   --effort low|medium|high|xhigh|max, --model <name>,
//   --json-schema <json string or path>,
//   --dangerously-skip-permissions, --mode accept-edits|auto|plan,
//   --sandbox, --add-dir, --conversation <id> (resume), --settings <json>.
// `agy models` prints "Fetching available models..." then "<id>\t<name>"
// lines (e.g. "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)"); an unknown
// --model name exits 1, so checkModel() gates every launch.
// All functions are pure: callers inject the models text, stdout/stderr and
// exit code, so tests need no real CLI, home folder or network.

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const MODES = ["accept-edits", "auto", "plan"];
export const DEFAULT_TIMEOUT_SEC = 1800;

// Small JSON schema for review verdicts (agy --json-schema accepts a JSON
// string or a path; callers pass JSON.stringify(REVIEW_SCHEMA)).
export const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["accept", "send-back"] },
    note: { type: "string" },
  },
  required: ["verdict", "note"],
  additionalProperties: false,
};

// argv for `agy --print=... --output-format json`. Always carries
// --print=<prompt> as the LAST argv element (agy 1.5.20 takes the next argv
// word as the --print prompt, so a bare --print followed by flags fails;
// the prompt must be attached with '='), plus --output-format json and
// --print-timeout "<n>s" (default 1800s; 0 waits forever). --effort is added
// only when given AND one of EFFORTS — an invalid value is omitted and the
// reason lands on argv.notes. --model is passed through as given; run
// checkModel() first so an unknown name can't exit 1.
export function buildArgs({ prompt, model, effort, timeoutSec, jsonSchema, mode, resumeId } = {}) {
  const argv = ["--output-format", "json"];
  const notes = [];
  const timeout = Number.isFinite(timeoutSec) && timeoutSec >= 0 ? Math.floor(timeoutSec) : DEFAULT_TIMEOUT_SEC;
  if (timeoutSec != null && (!Number.isFinite(timeoutSec) || timeoutSec < 0)) notes.push(`timeoutSec ${timeoutSec} invalid, using ${DEFAULT_TIMEOUT_SEC}s`);
  argv.push("--print-timeout", `${timeout}s`);
  if (effort != null && effort !== "") {
    const e = String(effort).toLowerCase();
    if (EFFORTS.includes(e)) argv.push("--effort", e);
    else notes.push(`effort "${effort}" not one of ${EFFORTS.join("/")}, omitted`);
  }
  if (model) argv.push("--model", String(model));
  if (jsonSchema != null && jsonSchema !== "") {
    argv.push("--json-schema", typeof jsonSchema === "string" ? jsonSchema : JSON.stringify(jsonSchema));
  }
  if (mode) {
    if (MODES.includes(String(mode))) argv.push("--mode", String(mode));
    else notes.push(`mode "${mode}" not one of ${MODES.join("/")}, omitted`);
  }
  if (resumeId) argv.push("--conversation", String(resumeId));
  argv.push(`--print=${String(prompt ?? "")}`);
  if (notes.length) argv.notes = notes;
  return argv;
}

// The effort level baked into a model id ("gemini-4-hydrogen-xhigh") or a
// display name ("Gemini 4 Hydrogen (High)"); null when neither carries one.
// agy calls the xhigh level "Extra" on Neon and Hydrogen (models page,
// checked 2026-11-30), so "extra" reads back as xhigh.
const EFFORT_WORD = "(?:low|medium|high|xhigh|max|extra)";
function effortOf(entry) {
  const m = String(entry?.id ?? "").match(new RegExp(`-(${EFFORT_WORD})$`, "i")) ||
    String(entry?.name ?? "").match(new RegExp(`\\((${EFFORT_WORD})\\)\\s*$`, "i"));
  if (!m) return null;
  const w = m[1].toLowerCase();
  return w === "extra" ? "xhigh" : w;
}

// Pick order for fuzzy name matches: -high first (the lead runs --effort high),
// then the stronger leftovers, then weaker; unknown effort sorts last.
const EFFORT_PICK = ["high", "max", "xhigh", "medium", "low"];
const effortRank = (entry) => {
  const i = EFFORT_PICK.indexOf(effortOf(entry));
  return i < 0 ? EFFORT_PICK.length : i;
};

// Parse `agy models` output: skip the "Fetching available models..." banner,
// each model is "<id>\t<name>". Accepts an id or a display name, case-
// insensitive; a name matches with or without its trailing "(...)" suffix
// (e.g. "Gemini 4 Hydrogen" matches "Gemini 4 Hydrogen (High)"). Anything not
// in the list is refused so we never launch a --model that exits 1.
export function checkModel(model, modelsText) {
  const want = String(model ?? "").trim();
  if (!want) return { ok: false, id: null, why: "no model given" };
  const entries = [];
  for (const line of String(modelsText ?? "").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("Fetching")) continue;
    const tab = t.indexOf("\t");
    if (tab > 0) entries.push({ id: t.slice(0, tab).trim(), name: t.slice(tab + 1).trim() });
  }
  const lower = want.toLowerCase();
  const norm = (s) => s.toLowerCase().replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
  const byId = entries.find((e) => e.id.toLowerCase() === lower);
  if (byId) return { ok: true, id: byId.id, why: `id match` };
  const byName = entries.find((e) => e.name.toLowerCase() === lower);
  if (byName) return { ok: true, id: byName.id, why: `name match "${byName.name}"` };
  const base = norm(want);
  const fuzzy = entries.filter((e) => norm(e.name) === base);
  if (fuzzy.length) {
    // Several effort variants can share one bare name ("Gemini 4 Hydrogen" is
    // -low/-medium/-high/-xhigh). First-listed is not a pick: prefer the -high
    // thinking level (the lead's default effort), then the stronger leftovers,
    // then weaker; entries with no readable effort keep list order.
    const pick = fuzzy.reduce((a, b) => (effortRank(b) < effortRank(a) ? b : a));
    return { ok: true, id: pick.id, why: `name match "${pick.name}"${fuzzy.length > 1 ? ` (${fuzzy.length} models share it, picked "${pick.id}")` : ""}` };
  }
  return { ok: false, id: null, why: `"${want}" not in \`agy models\`` };
}

// Depth of a JSON fragment's open {/[ brackets, ignoring string contents.
// null when the fragment ends inside an unterminated string.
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

// Finds every complete top-level JSON object in text and returns the LAST one
// that parses, as {obj, start, end} with start/end bounding the object's raw
// text span (end exclusive) inside the input. Tolerates leading log lines,
// plain text and pretty-printed docs; a doc that never balances is ignored.
function lastJsonObject(text) {
  const s = String(text ?? "");
  let found = null;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "{") continue;
    // Find this object's matching close brace.
    let depth = 0, str = false, esc = false, end = -1;
    for (let j = i; j < s.length; j++) {
      const ch = s[j];
      if (str) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') str = false;
      } else if (ch === '"') str = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end < 0) break; // nothing after here can balance either
    try {
      const parsed = JSON.parse(s.slice(i, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) found = { obj: parsed, start: i, end: end + 1 };
    } catch {}
    i = end; // skip inside this doc; a later { starts the next candidate
  }
  return found;
}

const OK_STATUSES = new Set(["success", "ok", "completed", "done"]);
const BAD_STATUSES = new Set(["error", "failed", "failure", "cancelled", "canceled", "denied"]);
const DENIED_RE = /\b(denied|permission|not approved|requires approval)\b/i;
const WALL_RE = /\b(quota|limit reached|resource_exhausted)\b/i;

function num(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

// Reads reported token counts from a usage object. Only fields the source
// actually reported count; total falls back to input+output only when both
// are known. Returns null when nothing was reported.
function readTokens(usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = num(usage.input_tokens ?? usage.input ?? usage.prompt_tokens);
  const output = num(usage.output_tokens ?? usage.output ?? usage.completion_tokens);
  let total = num(usage.total_tokens ?? usage.total);
  if (total === null && input !== null && output !== null) total = input + output;
  if (input === null && output === null && total === null) return null;
  return { input, output, total };
}

// Judges one finished `agy --print` run. Inputs are injected: code = exit
// code, stdout/stderr = captured output. With merged:true the caller could
// not separate the streams (stdout and stderr shared one fd), so stdout IS
// the merged log: the result is still the LAST JSON object in it, and every
// byte outside that object's text span counts as stderr text for the denial
// and wall checks — the object's own answer never does. With merged false or
// absent behaviour is exactly as before. Returns
// {ok, status, text, tokens, denied, wall, why}:
//  - non-zero exit is always a failure;
//  - a permission/approval denial notice on stderr fails even at exit 0;
//    in merged mode the notice can sit in the log lines around the result
//    object (agy exits 0 on a denied approval, so this is the only catch);
//  - the result is the LAST JSON object on stdout (log lines tolerated);
//    its status field decides success vs error/failed/cancelled/denied;
//  - token counts come only from reported usage fields, else null;
//  - quota/limit wording sets wall:true.
export function judgeResult({ code, stdout, stderr, merged } = {}) {
  const out = String(stdout ?? "");
  const hit = lastJsonObject(out);
  const obj = hit ? hit.obj : null;
  let err = String(stderr ?? "");
  if (merged) {
    const outside = hit ? out.slice(0, hit.start) + "\n" + out.slice(hit.end) : out;
    if (outside.trim()) err = err ? `${err}\n${outside}` : outside;
  }
  const statusRaw = obj && typeof obj.status === "string" ? obj.status.toLowerCase() : null;
  const status = statusRaw ?? (obj ? "unknown" : "error");
  const text = obj
    ? [obj.text, obj.result, obj.output, obj.message].find((v) => typeof v === "string" && v) ?? ""
    : "";
  const tokens = obj ? readTokens(obj.usage ?? obj.tokens) : null;
  const deniedLine = err.split("\n").find((l) => DENIED_RE.test(l));
  const denied = deniedLine != null;
  // Quota wording counts only where agy reports errors: stderr, a failed
  // result's error/message, or non-JSON stdout of a failed run. The model's
  // own answer text on a successful run never counts (a job about quotas
  // would otherwise look like a wall).
  const failedObj = obj && !OK_STATUSES.has(status);
  const errFields = failedObj ? [obj.error, obj.message, obj.result, obj.text].map((v) => (typeof v === "string" ? v : v ? JSON.stringify(v) : "")).join("\n") : "";
  const wall = WALL_RE.test(err) || WALL_RE.test(errFields) || (!obj && code !== 0 && WALL_RE.test(out));
  const base = { ok: false, status, text, tokens, denied, wall, why: "" };

  if (code !== 0) {
    base.why = `exit code ${code}${err.trim() ? `: ${err.trim().split("\n").pop()}` : ""}`;
    return base;
  }
  if (denied) {
    base.why = `approval/permission denial on stderr: ${deniedLine.trim()}`;
    return base;
  }
  if (!obj) {
    base.status = "error";
    base.why = "no JSON result object on stdout";
    return base;
  }
  if (OK_STATUSES.has(status)) {
    base.ok = true;
    base.why = "";
    return base;
  }
  if (BAD_STATUSES.has(status)) {
    base.why = `agy reported status "${statusRaw}"`;
    return base;
  }
  base.why = `unrecognized status "${statusRaw ?? "(none)"}"`;
  return base;
}
