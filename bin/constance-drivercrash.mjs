// Driver crash log. When the Constance driver process dies, the supervisor
// records one JSON line per crash in <stateDir>/driver-crashes.jsonl so the
// next start can say what happened calmly and refuse to crash-loop: too many
// crashes inside a short window means she stays stopped until the owner
// starts her again. The file is append-only in spirit but rewritten whole
// (last MAX_LINES kept) through a temp file + rename, so a reader never sees
// a torn line.
import fs from "node:fs";
import path from "node:path";

const FILE = "driver-crashes.jsonl";
export const MAX_LINES = 50;
export const ERROR_CAP = 4000;
export const DEFAULT_MAX = 3;
export const DEFAULT_WINDOW_MS = 10 * 60e3;

const fileOf = (stateDir) => path.join(stateDir, FILE);

function atomicRewrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// Every parseable entry, oldest first. Bad lines are skipped, never fatal;
// a missing file is simply no crashes.
function readAll(stateDir) {
  let text;
  try { text = fs.readFileSync(fileOf(stateDir), "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object" && Number.isFinite(e.at)) out.push(e);
    } catch {}
  }
  return out;
}

// Record one driver crash. `now` is injectable for tests.
export function recordCrash(stateDir, { pid, code, signal, error, now = Date.now() } = {}) {
  const entry = {
    at: now,
    pid: Number.isFinite(pid) ? pid : null,
    code: Number.isFinite(code) ? code : null,
    signal: typeof signal === "string" && signal ? signal : null,
    error: typeof error === "string" && error ? error.slice(0, ERROR_CAP) : "",
  };
  const lines = readAll(stateDir).map((e) => JSON.stringify(e));
  lines.push(JSON.stringify(entry));
  atomicRewrite(fileOf(stateDir), lines.slice(-MAX_LINES).join("\n") + "\n");
  return entry;
}

// Crashes recorded inside the window ending at `now`.
export function readCrashes(stateDir, windowMs, now = Date.now()) {
  const since = now - windowMs;
  return readAll(stateDir).filter((e) => e.at >= since && e.at <= now);
}

// True while restarts are still allowed: fewer than `max` crashes inside
// `windowMs`. At `max` or more she stays stopped for the owner to start her.
export function shouldRestart(stateDir, { max = DEFAULT_MAX, windowMs = DEFAULT_WINDOW_MS, now = Date.now() } = {}) {
  return readCrashes(stateDir, windowMs, now).length < max;
}

const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

// The one calm line the panel/log may show about the last crash, or "" when
// there is nothing to say. Uses the same restart budget as shouldRestart().
export function crashLine(stateDir, { now = Date.now(), max = DEFAULT_MAX, windowMs = DEFAULT_WINDOW_MS } = {}) {
  const crashes = readAll(stateDir);
  if (!crashes.length) return "";
  if (!shouldRestart(stateDir, { max, windowMs, now })) {
    const mins = Math.max(1, Math.round(windowMs / 60e3));
    return `Constance's driver crashed ${readCrashes(stateDir, windowMs, now).length} times in ${mins} minute${mins === 1 ? "" : "s"}; she stays stopped until you start her again.`;
  }
  const last = crashes[crashes.length - 1];
  return `Constance's driver restarted after a crash at ${hhmm(last.at)}.`;
}
