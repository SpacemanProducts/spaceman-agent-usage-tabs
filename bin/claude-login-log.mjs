// Claude login monitor (1.67): a small log of how the Claude reading and login
// behave over time, so `doctor` can show how long a login really lasts.
//
// claude-login-log.jsonl in the collector's state dir, one JSON object a line:
//   { at, kind: "state", state: "fresh" | "stale" | "expired", detail }
//       written only when the reading's state CHANGES (a collector run every
//       minute must not add a line each time): fresh = limits read now,
//       stale = showing an out-of-date reading (HTTP error, network, 429),
//       expired = the login's token expired or there is no login at all.
//   { at, kind: "renewal", result, detail }
//       one per real renewal attempt (claude-login.mjs resolveLogin outcomes
//       "renewed", "still-expired", "failed", "no-cli"), keyed by the attempt's
//       own time so the same attempt is never logged twice. Cooldown/fresh
//       decisions are not attempts and are not logged.
// Only this log is written; credentials stay read-only (the collector never
// writes or refreshes them). Entries older than KEEP_DAYS are dropped on write.
import fs from "node:fs";
import path from "node:path";

export const LOG_NAME = "claude-login-log.jsonl";
export const KEEP_DAYS = 30;
export const SHOW_DAYS = 7;
const DAY = 86400e3;
const MAX_LINES = 2000;
const ATTEMPTS = new Set(["renewed", "still-expired", "failed", "no-cli"]);
const STATES = new Set(["fresh", "stale", "expired"]);

export const logFile = (dir) => path.join(dir, LOG_NAME);

export function readLoginLog(dir) {
  let text = "";
  try { text = fs.readFileSync(logFile(dir), "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object" && Number.isFinite(Number(e.at)) && (e.kind === "state" || e.kind === "renewal")) out.push({ ...e, at: Number(e.at) });
    } catch {}
  }
  return out.sort((a, b) => a.at - b.at);
}

function save(dir, events, now) {
  const kept = events.filter((e) => e.at >= now - KEEP_DAYS * DAY).slice(-MAX_LINES);
  fs.mkdirSync(dir, { recursive: true });
  const file = logFile(dir), tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, kept.map((e) => JSON.stringify(e)).join("\n") + (kept.length ? "\n" : ""));
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// The reading's state from one collector result: { loginExpired, limits, fetchedAt,
// status } as claudeLimits() returns it. null = nothing to say (a cached reading
// reused inside the 5-minute window is neither news nor a change).
export function readingState(lim, now = Date.now()) {
  if (!lim || typeof lim !== "object") return null;
  if (lim.loginExpired === true || /^Not signed in/.test(String(lim.status || ""))) return "expired";
  if (lim.cached) return null;
  if (Number(lim.fetchedAt) > now - 60e3 && Array.isArray(lim.limits) && lim.limits.length) return "fresh";
  return "stale";
}

// Record one collector reading. state: "fresh"|"stale"|"expired"|null; renew: the
// collector's loginRenew record ({at, result, detail, lastAttempt?}) or null.
// Returns the events it appended ([] when nothing changed).
export function noteReading(dir, { state = null, detail = "", renew = null } = {}, now = Date.now()) {
  const events = readLoginLog(dir);
  const added = [];
  const loggedAttempts = new Set(events.filter((e) => e.kind === "renewal").map((e) => e.attemptAt));
  // The attempt this run made, or an earlier one carried along as lastAttempt.
  for (const a of [renew?.lastAttempt, renew]) {
    if (!a || !ATTEMPTS.has(a.result)) continue;
    const at = Number(a.at);
    if (!Number.isFinite(at) || at < now - KEEP_DAYS * DAY || loggedAttempts.has(at)) continue;
    loggedAttempts.add(at);
    added.push({ at, kind: "renewal", result: a.result, detail: String(a.detail || "").slice(0, 160), attemptAt: at });
  }
  if (STATES.has(state)) {
    const last = [...events].reverse().find((e) => e.kind === "state");
    if (!last || last.state !== state) added.push({ at: now, kind: "state", state, detail: String(detail || "").slice(0, 160) });
  }
  if (added.length) save(dir, [...events, ...added].sort((a, b) => a.at - b.at), now);
  return added;
}

const two = (n) => String(n).padStart(2, "0");
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
export const span = (ms) => {
  const m = Math.max(0, Math.round(ms / 60e3));
  return m >= 60 ? `${Math.floor(m / 60)}h ${two(m % 60)}m` : `${m}m`;
};
const WORD = {
  fresh: "reading fresh again", stale: "reading went stale", expired: "login expired",
  renewed: "renewal attempt: renewed", "still-expired": "renewal attempt: still expired",
  failed: "renewal attempt: failed", "no-cli": "renewal attempt: claude CLI not found",
};

// The last SHOW_DAYS days for doctor: { lines, lifetimes: [ms], text }. A login's
// lifetime runs from the moment it became good (fresh after an expiry, or a
// renewal that renewed) to the next "login expired"; only complete ones count.
export function summarize(events, now = Date.now()) {
  const since = now - SHOW_DAYS * DAY;
  const recent = events.filter((e) => e.at >= since && e.at <= now + 60e3);
  const lines = recent.map((e) => {
    const w = e.kind === "state" ? WORD[e.state] : WORD[e.result];
    return `${stamp(e.at)}  ${w || e.state || e.result}${e.detail ? ` (${e.detail})` : ""}`;
  });
  const lifetimes = [];
  let goodSince = null, expired = true;
  for (const e of recent) {
    const good = (e.kind === "renewal" && e.result === "renewed") || (e.kind === "state" && e.state === "fresh" && expired);
    if (good && goodSince === null) { goodSince = e.at; expired = false; }
    if (e.kind === "state" && e.state === "expired") {
      if (goodSince !== null) lifetimes.push(e.at - goodSince);
      goodSince = null; expired = true;
    }
  }
  const attempts = recent.filter((e) => e.kind === "renewal");
  const ok = attempts.filter((e) => e.result === "renewed").length;
  const head = `Claude login, last ${SHOW_DAYS} days`;
  const text = [head,
    recent.length ? `  ${recent.filter((e) => e.state === "expired").length} expir${recent.filter((e) => e.state === "expired").length === 1 ? "y" : "ies"}, ${recent.filter((e) => e.state === "stale").length} stale reading${recent.filter((e) => e.state === "stale").length === 1 ? "" : "s"}, ${attempts.length} renewal attempt${attempts.length === 1 ? "" : "s"} (${ok} renewed)` : "  nothing recorded yet",
    ...(lifetimes.length ? [`  a login lasted: ${lifetimes.map(span).join(", ")}`] : recent.length ? ["  no full login lifetime seen yet"] : []),
    ...lines.map((l) => `  ${l}`),
  ].join("\n");
  return { lines, lifetimes, text };
}
