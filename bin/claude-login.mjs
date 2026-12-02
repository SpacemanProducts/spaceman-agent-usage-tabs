// Keeps the Claude Code login usable without this plugin ever touching its
// credentials. claude renews its own OAuth token whenever it runs, so when
// the stored login's expiresAt has passed AND the collector's reading is
// stale (the caller only asks then) we run the smallest headless `claude`
// call once and read .credentials.json again. All I/O is injected so this is
// testable.
export const RENEW_COOLDOWN_MS = 10 * 60 * 1000; // never run claude more than once per 10 min
export const LOGIN_EXPIRED_STATUS = "Claude sign-in expired: open Claude Code once";

// login: {accessToken, expiresMs} | null; expiresMs non-finite counts as current
// (a credentials file without expiresAt is left to the usage endpoint to judge).
export const isCurrent = (login, now) =>
  !!login && !!login.accessToken && (!Number.isFinite(login.expiresMs) || login.expiresMs > now);

// read(): {accessToken, expiresMs} | null   kick(): void (runs claude briefly)
// state: {get(): number, set(ms)}          stale: false means the reading is
// fresh, so the CLI is never run. Returns {login, kicked, expired}.
export function resolveLogin({ read, kick, now = Date.now(), state, stale = true }) {
  let login = read();
  if (!login || !login.accessToken) return { login, kicked: false, expired: false, missing: true };
  if (isCurrent(login, now) || !stale) return { login, kicked: false, expired: !isCurrent(login, now) };
  const last = state.get();
  if (!(now - last < RENEW_COOLDOWN_MS)) {
    state.set(now);
    try { kick(); } catch {}
    login = read();
    if (isCurrent(login, Date.now())) return { login, kicked: true, expired: false };
    return { login, kicked: true, expired: true };
  }
  return { login, kicked: false, expired: true, cooledDown: true };
}
