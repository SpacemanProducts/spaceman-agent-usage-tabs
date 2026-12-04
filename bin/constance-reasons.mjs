// Constance: the plain-words reason table behind judge()'s skip keys.
//
// judge() (bin/constance-agents.mjs) tags every skip with a `reasonKey` from
// this table plus a `next` step in everyday words, so the panel (and the lead)
// can say WHY an agent can't take work and what fixes it without parsing the
// reason sentence. `reason` strings themselves are unchanged — existing
// callers keep reading them.
//
// `next` is null only for transient states that clear themselves (held-room,
// stale-reading); those entries say so in `reason` instead.
//
// Pure: no IO, no imports. reasonFor() fills the {pct}, {agent}, {setting},
// {reset} and {after} placeholders; an unknown key returns null.

export const REASONS = {
  "signin-expired": {
    reason: "its sign-in expired",
    next: "sign in to {agent} again with its own login command",
  },
  "signin-needed": {
    reason: "it isn't signed in",
    next: "sign in to {agent} once, then Constance can use it",
  },
  "keyring-locked": {
    reason: "its saved login is in the desktop keyring, which is locked or has no saved secret",
    next: "unlock your desktop keyring (log in to the desktop session)",
  },
  "keyring-optin": {
    reason: "its login lives in the desktop keyring, which the sandbox keeps closed",
    next: "turn on \"{setting}\" in Settings",
  },
  "limit-hit": {
    reason: "it hit a limit ({pct}% used)",
    next: "wait for its reset, or let Constance pick another agent",
  },
  "limit-pct": {
    reason: "it's at {pct}% of a limit",
    next: "it resets on its own{reset}; Constance uses it again{after}",
  },
  network: {
    reason: "can't reach its usage server (network down?)",
    next: "check your connection; it retries by itself",
  },
  "stale-reading": {
    reason: "its usage reading is out of date — it clears by itself on the next refresh",
    next: null,
  },
  "cant-read": {
    reason: "can't read its limits",
    next: "check that {agent} is signed in and its CLI still works",
  },
  "not-installed": {
    reason: "it's not installed",
    next: "install {agent} to use it",
  },
  "no-launch": {
    reason: "it has no headless launch Constance can drive",
    next: "use it by hand, or add a headless launch for it",
  },
  "setting-off": {
    reason: "it's switched off in Settings",
    next: "turn on \"{setting}\" in Settings",
  },
  paused: {
    reason: "Constance paused it",
    next: "it retries by itself at the pause's retry time",
  },
  "held-room": {
    reason: "its slot is held for a running job — it frees by itself",
    next: null,
  },
  "sandbox-missing": {
    reason: "it can't run inside the sandbox Constance requires",
    next: "fix the sandbox setup (bubblewrap and its helpers) and it becomes usable",
  },
};

const PLACEHOLDER = /\{(pct|agent|setting|reset|after)\}/g;

// { key, reason, next } for a table key with {pct}/{agent}/{setting} filled
// from `vars`, or null for an unknown key. Placeholders with no var keep
// their {name} text rather than guessing a value. limit-pct's {reset}/{after}
// are judge()'s optional pair: " (in 2h 10m)" + " after that" when the fullest
// meter's resetsAt is known, "" + " after the reset" when it isn't — callers
// that know no reset time (constance-doctor.mjs) should pass those two vars
// or the placeholders show literally.
export function reasonFor(key, vars = {}) {
  const e = Object.hasOwn(REASONS, key) ? REASONS[key] : null;
  if (!e || typeof e !== "object") return null;
  const fill = (s) => (typeof s === "string"
    ? s.replace(PLACEHOLDER, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])))
    : s);
  return { key, reason: fill(e.reason), next: e.next == null ? null : fill(e.next) };
}
