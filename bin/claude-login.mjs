// Keeps the Claude Code login usable without this plugin ever touching its
// credentials. claude renews its own OAuth token whenever it runs, so when
// the stored login's expiresAt has passed AND the collector's reading is
// stale (the caller only asks then) we run the smallest headless `claude`
// call once and read .credentials.json again. All I/O is injected so this is
// testable.
export const RENEW_COOLDOWN_MS = 10 * 60 * 1000; // never run claude more than once per 10 min
export const LOGIN_EXPIRED_STATUS = "Claude sign-in expired: open Claude Code once";

// Every renewal decision lands on the Claude record (and in claude-login.json)
// as loginRenew = {at, result, detail}; result is exactly one of:
//   fresh         login current (or the reading is fresh), nothing ran
//   renewed       claude ran and the login is current again
//   still-expired claude ran ok but expiresAt is still past
//   failed        claude exited non-zero / timed out / threw (detail says why)
//   no-cli        claude is not on PATH
//   no-login      no usable .credentials.json at all
//   cooldown      expired but skipped: the last attempt is under 10 min old
export const LOGIN_RENEW_RESULTS = ["fresh", "renewed", "still-expired", "failed", "no-cli", "no-login", "cooldown"];

// login: {accessToken, expiresMs} | null; expiresMs non-finite counts as current
// (a credentials file without expiresAt is left to the usage endpoint to judge).
export const isCurrent = (login, now) =>
  !!login && !!login.accessToken && (!Number.isFinite(login.expiresMs) || login.expiresMs > now);

// read(): {accessToken, expiresMs} | null
// kick(): runs claude briefly; may return {ok, noCli, detail} — a non-object
// return (void, a counter) means the CLI ran to completion, {ok:false} a
// failed run, {noCli:true} that claude is not on PATH. Throwing counts as a
// failed run.
// state: {get(): number, set(ms)}          stale: false means the reading is
// fresh, so the CLI is never run. Returns {login, kicked, expired, result, detail}.
export function resolveLogin({ read, kick, now = Date.now(), state, stale = true }) {
  let login = read();
  if (!login || !login.accessToken) return { login, kicked: false, expired: false, missing: true, result: "no-login", detail: "no usable login" };
  if (isCurrent(login, now)) return { login, kicked: false, expired: false, result: "fresh" };
  if (!stale) return { login, kicked: false, expired: true, result: "fresh" };
  const last = state.get();
  if (now - last < RENEW_COOLDOWN_MS) return { login, kicked: false, expired: true, cooledDown: true, result: "cooldown" };
  state.set(now);
  let outcome;
  try {
    const o = kick();
    outcome = o && typeof o === "object" ? o : { ok: true };
  } catch (e) { outcome = { ok: false, detail: String(e?.message || e).slice(0, 120) }; }
  login = read();
  const current = isCurrent(login, Date.now());
  if (outcome.noCli) return { login, kicked: true, expired: true, result: "no-cli", detail: String(outcome.detail || "claude not on PATH").slice(0, 120) };
  if (!outcome.ok) return { login, kicked: true, expired: !current, result: "failed", detail: String(outcome.detail || "claude run failed").slice(0, 120) };
  return { login, kicked: true, expired: !current, result: current ? "renewed" : "still-expired", detail: String(outcome.detail || "").slice(0, 120) };
}
