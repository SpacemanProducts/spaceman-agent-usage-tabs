import assert from "node:assert/strict";
import { resolveLogin, isCurrent, RENEW_COOLDOWN_MS, LOGIN_EXPIRED_STATUS } from "./claude-login.mjs";
const NOW = 1_000_000_000_000;
const mkState = (v = 0) => ({ v, get() { return this.v; }, set(x) { this.v = x; } });
const creds = (expiresMs) => ({ accessToken: "t", expiresMs });

// 0. The status string the collector must show is the mandated one.
assert.equal(LOGIN_EXPIRED_STATUS, "Claude sign-in expired: open Claude Code once");

// 1. Current login: claude is never run, reading stale or not.
let kicks = 0;
let r = resolveLogin({ read: () => creds(NOW + 3600e3), kick: () => kicks++, now: NOW, state: mkState() });
assert.equal(r.kicked, false); assert.equal(kicks, 0); assert.equal(r.expired, false);

// 2. Expired login + stale reading: kicked once; the CLI renewed it.
let current = creds(NOW - 1000); kicks = 0;
r = resolveLogin({ read: () => current, kick: () => { kicks++; current = creds(Date.now() + 3600e3); }, now: NOW, state: mkState() });
assert.equal(kicks, 1); assert.equal(r.kicked, true); assert.equal(r.expired, false); assert.ok(isCurrent(r.login, Date.now()));

// 3. Expired login but a FRESH reading (stale:false): claude is never run —
//    the cached limits are still good, no reason to touch the login.
kicks = 0;
r = resolveLogin({ read: () => creds(NOW - 1000), kick: () => kicks++, now: NOW, state: mkState(), stale: false });
assert.equal(kicks, 0); assert.equal(r.kicked, false); assert.equal(r.expired, true);

// 4. Expired login the CLI cannot renew (refresh token dead): expired, not an error.
kicks = 0;
r = resolveLogin({ read: () => creds(NOW - 1000), kick: () => kicks++, now: NOW, state: mkState() });
assert.equal(r.expired, true); assert.equal(r.kicked, true); assert.equal(kicks, 1);

// 5. Cooldown: a second attempt within 10 minutes does not run claude again.
const st = mkState(); kicks = 0;
resolveLogin({ read: () => creds(NOW - 1000), kick: () => kicks++, now: NOW, state: st });
r = resolveLogin({ read: () => creds(NOW - 1000), kick: () => kicks++, now: NOW + RENEW_COOLDOWN_MS - 1, state: st });
assert.equal(kicks, 1); assert.equal(r.cooledDown, true); assert.equal(r.expired, true);
resolveLogin({ read: () => creds(NOW - 1000), kick: () => kicks++, now: NOW + RENEW_COOLDOWN_MS + 1, state: st });
assert.equal(kicks, 2, "retries after the cooldown");

// 6. No login at all: claude is not run (nothing to refresh).
kicks = 0;
r = resolveLogin({ read: () => null, kick: () => kicks++, now: NOW, state: mkState() });
assert.equal(kicks, 0); assert.equal(r.missing, true); assert.equal(r.expired, false);

// 7. Credentials without expiresAt count as current: the usage endpoint judges them.
kicks = 0;
r = resolveLogin({ read: () => ({ accessToken: "t", expiresMs: NaN }), kick: () => kicks++, now: NOW, state: mkState() });
assert.equal(kicks, 0); assert.equal(r.expired, false);

// 8. A kick that throws is survived.
r = resolveLogin({ read: () => creds(NOW - 1000), kick: () => { throw new Error("boom"); }, now: NOW, state: mkState() });
assert.equal(r.expired, true);

// 9. Ordinary input that must NOT trigger a renew: expiresAt exactly now is
//    still expired (boundary), a future expiresAt is not.
assert.equal(isCurrent(creds(NOW), NOW), false, "expiresAt == now is expired");
assert.equal(isCurrent(creds(NOW + 1), NOW), true);

console.log("claude-login: all tests passed");
