// Constance's self-improvement loop: near a goal's end a free Devin reads the
// productivity numbers and names the top 3 fixes; the next goal's first
// planning step gets told which fixes were done and whether their number
// moved. improvePrompt builds the read-only prompt, parseFixes reads its
// 'FIX n: number | gain | change' lines back, save keeps them per goal, and
// followUp turns last goal's fixes plus the old/new records into plain lines.
import fs from "node:fs";
import path from "node:path";

const MAX_FIXES = 3;

// ------------------------------------------------------------------ records

// A productivity record is { numbers: { name: value | { value, unit, better } } }
// (top-level numeric fields are also read, numbers first). `better` says which
// way is good: "up"/"higher" or "down"/"lower"; default is "up".
// Top-level record fields that are metadata, never productivity numbers.
const META_KEYS = new Set(["at", "ts", "time", "date", "goal", "goalId", "id", "name", "title", "numbers"]);

function numEntry(record, name) {
  const nums = record && typeof record === "object" ? record.numbers : null;
  let raw = nums && typeof nums === "object" ? nums[name] : undefined;
  if (raw === undefined && record && typeof record === "object") raw = record[name];
  if (raw === undefined || raw === null) return null;
  const e = typeof raw === "object" ? raw : { value: raw };
  const value = Number(e.value);
  const b = String(e.better ?? "");
  return {
    value: Number.isFinite(value) ? value : null,
    unit: typeof e.unit === "string" ? e.unit : "",
    better: /^(down|lower)$/i.test(b) ? "down" : /^(up|higher)$/i.test(b) ? "up" : null,
  };
}

// All readable numbers of a record, name -> entry (value may be null).
export function recordNumbers(record) {
  const out = {};
  if (!record || typeof record !== "object") return out;
  const nums = record.numbers && typeof record.numbers === "object" ? record.numbers : {};
  const names = new Set(Object.keys(nums));
  for (const [k, v] of Object.entries(record)) {
    if (META_KEYS.has(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) names.add(k);
    else if (v && typeof v === "object" && Number.isFinite(Number(v.value))) names.add(k);
  }
  for (const name of names) {
    const e = numEntry(record, name);
    if (e) out[name] = e;
  }
  return out;
}

// Which direction is better for `name`: the record's own entry, then the
// compare argument (a { direction: {name: ...} } map, a plain {name: dir}
// map, or a previous record whose entries carry better/unit), default "up".
function betterOf(record, compare, name) {
  const own = numEntry(record, name);
  if (own && own.better) return own.better;
  const dir = (v) => (/^(down|lower)$/i.test(String(v ?? "")) ? "down" : /^(up|higher)$/i.test(String(v ?? "")) ? "up" : null);
  const from = (c, n) => {
    if (!c || typeof c !== "object") return null;
    const d0 = dir(c.direction && typeof c.direction === "object" ? c.direction[n] : undefined);
    if (d0) return d0;
    const d = dir(c[n]);
    if (d) return d;
    const nums = c.numbers && typeof c.numbers === "object" ? c.numbers : null;
    if (nums && nums[n] && typeof nums[n] === "object") {
      const e = dir(nums[n].better);
      if (e) return e;
    }
    const e = numEntry(c, n);
    return e ? e.better : null;
  };
  return from(compare, name) || "up";
}

const fmtVal = (e) => (e && e.value !== null && e.value !== undefined ? `${e.value}${e.unit ? " " + e.unit : ""}` : "not available");

// ------------------------------------------------------------------ prompt

// The read-only prompt handed to a free Devin near goal end. productivityRecord
// carries the numbers to read; compare (optional) is a previous record or a
// direction map telling which way each number should move. Returns the prompt
// text; the only output contract is the 'FIX n: number | gain | change' lines.
export function improvePrompt(productivityRecord, compare) {
  const nums = recordNumbers(productivityRecord);
  const names = Object.keys(nums);
  const lines = names.map((n) => {
    const e = nums[n];
    const dir = betterOf(productivityRecord, compare, n);
    const prev = numEntry(compare, n);
    let s = `- ${n}: ${fmtVal(e)} (better when it goes ${dir === "down" ? "down" : "up"})`;
    if (prev && prev.value !== null) s += `, was ${prev.value}${prev.unit ? " " + prev.unit : ""}`;
    return s;
  });
  return [
    "Read-only self-improvement pass near the end of a Constance goal. Change nothing: no edits, no files, no commits.",
    "Here are this goal's productivity numbers:",
    ...(lines.length ? lines : ["- (no numbers recorded)"]),
    "Write the top 3 fixes that would most improve these numbers next goal.",
    "Each fix must name the number it targets and the expected gain, one per line, exactly:",
    "FIX n: <number name> | <expected gain> | <what to change>",
    "n is 1-3, <number name> must be one of the names above verbatim. If nothing needs fixing, write \"NO FIXES\" and say why.",
  ].join("\n");
}

// ------------------------------------------------------------------ parse

const FIX_LINE = /^\s*FIX\s*:?\s*(\d+)\s*:\s*(.*)$/i;

// Parse a report's FIX lines into [{ n, number, gain, change }], at most 3.
// Tolerant: 'FIX 1:', 'FIX: 1:', extra whitespace and extra '|' inside the
// change text are fine; duplicate n keeps the first; anything else is skipped.
export function parseFixes(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(FIX_LINE);
    if (!m) continue;
    const n = Number(m[1]);
    const parts = m[2].split("|").map((s) => s.trim());
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts.slice(2).join("|").trim()) continue;
    if (seen.has(n) || out.length >= MAX_FIXES) continue;
    seen.add(n);
    out.push({ n, number: parts[0], gain: parts[1], change: parts.slice(2).join(" | ") });
  }
  return out;
}

// ------------------------------------------------------------------ save

export function improveFile(dir, goalId) {
  return path.join(dir, `improve-${String(goalId).replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
}

// Keep a goal's parsed fixes for the next goal's planning step. Atomic write,
// same tmp+rename pattern as the other state files. Returns the file path.
export function save(dir, goalId, fixes) {
  fs.mkdirSync(dir, { recursive: true });
  const file = improveFile(dir, goalId);
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ goalId, at: Date.now(), fixes: fixes || [] }, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return file;
}

export function readImprove(dir, goalId) {
  try {
    const d = JSON.parse(fs.readFileSync(improveFile(dir, goalId), "utf8"));
    return Array.isArray(d && d.fixes) ? d.fixes : [];
  } catch { return []; }
}

// ------------------------------------------------------------------ follow-up

// Was this fix done? Done ids can arrive as done:true / status:"done" /
// doneIds:[...] on the fix itself, or as a top-level `done` list of n values
// (or number names) when prevFixes is the saved { fixes, done } shape.
function fixDone(f, topDone) {
  if (topDone) {
    if (topDone.has(f.n) || topDone.has(f.number)) return true;
  }
  if (f.done === true || f.status === "done") return true;
  if (Array.isArray(f.doneIds) && f.doneIds.length) return true;
  return false;
}

const normName = (s) => String(s ?? "").trim().toLowerCase();

// Find a record's entry for a fix's number name: exact, then case-insensitive.
function lookup(record, name) {
  const nums = record && typeof record === "object" ? record.numbers : null;
  if (nums && typeof nums === "object" && nums[name] !== undefined) return numEntry(record, name);
  if (record && typeof record === "object" && record[name] !== undefined) return numEntry(record, name);
  const want = normName(name);
  for (const key of Object.keys(nums && typeof nums === "object" ? nums : {})) {
    if (normName(key) === want) return numEntry(record, key);
  }
  if (record && typeof record === "object") {
    for (const key of Object.keys(record)) {
      if (key !== "numbers" && normName(key) === want) return numEntry(record, key);
    }
  }
  return null;
}

// Lines for the next goal's first planning step: which of last goal's fixes
// was done and whether its targeted number moved between prevRecord and
// newRecord — "got worse" when it moved against the better direction, and
// "not available" whenever either reading is missing. prevFixes is the parsed
// fix list (or the saved file object); done-ness comes from the fix entries
// or a top-level done list, per fixDone.
export function followUp(prevFixes, prevRecord, newRecord) {
  const obj = prevFixes && typeof prevFixes === "object" && !Array.isArray(prevFixes) ? prevFixes : null;
  const fixes = Array.isArray(prevFixes) ? prevFixes : Array.isArray(obj && obj.fixes) ? obj.fixes : [];
  const topDone = obj && Array.isArray(obj.done)
    ? new Set(obj.done.map((d) => (typeof d === "number" ? d : normName(d))))
    : null;
  const lines = [];
  for (const f of fixes.slice(0, MAX_FIXES)) {
    if (!f || typeof f !== "object") continue;
    const label = `Fix ${f.n ?? "?"} (${f.number || "?"})`;
    const status = fixDone(f, topDone) ? "done" : "not done";
    const before = lookup(prevRecord, f.number);
    const after = lookup(newRecord, f.number);
    if (!before || !after || before.value === null || after.value === null) {
      lines.push(`${label}: ${status}; ${f.number || "number"} not available.`);
      continue;
    }
    const dir = betterOf(newRecord, prevRecord, f.number) || betterOf(prevRecord, null, f.number);
    const delta = after.value - before.value;
    if (delta === 0) {
      lines.push(`${label}: ${status}; ${f.number} unchanged at ${fmtVal(after)}.`);
    } else {
      const moved = dir === "down" ? delta < 0 : delta > 0;
      const how = moved ? "improved" : "got worse";
      lines.push(`${label}: ${status}; ${f.number} ${fmtVal(before)} -> ${fmtVal(after)} (${how}).`);
    }
  }
  return lines;
}
