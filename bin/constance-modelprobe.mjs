// Constance: pick a model for a delegated job and prove it answers before
// trusting it. Unwired for now — a later job calls this from
// constance-handouts.mjs. Pure-ish: the agent CLI is injected as `run`, so
// tests never touch a real login, keyring or HOME.
//
// probeModel({ agent, model, run, timeoutMs }) asks the agent's own CLI a
// one-word question through run(agent, model, prompt) -> { code, stdout,
// stderr } (sync or async). ok only on exit 0 AND "OK" in stdout; a refusal
// or quota message in either stream fails with that reason; a run past
// timeoutMs fails "timed out". Results can be cached per agent+model for
// CACHE_MS in a caller-passed Map.
//
// lastWorkingModel(jobLogEntries, agent) is the newest model a finished or
// accepted job for that agent ran on (from constance-joblog.mjs records),
// or null when the log has none.
//
// chooseModel({ agent, wanted, current, probe, lastWorking, cache, now })
// returns { model, switched, note }: no probe when wanted === current; else
// probe wanted, keep it on success, and on failure stay on current (or
// lastWorking when current is unknown) with note
// "stayed on X: Y failed a test (reason)". `probe` is called as
// probe({ agent, model }) and may be sync or async.

export const PROBE_PROMPT = "Reply with the single word OK.";
export const CACHE_MS = 6 * 60 * 60 * 1000;

// Refusal/quota text a real CLI prints when the model can't be used. The
// reason reported is the canonical label, not the raw match, so notes stay
// stable. "quota" also catches "insufficient quota"; free-usage-exhausted is
// Grok's free-cap 429.
const REFUSALS = [
  [/upgrade to pro/i, "Upgrade to Pro"],
  [/rate limit/i, "rate limit"],
  [/quota/i, "quota"],
  [/free-usage-exhausted/i, "free-usage-exhausted"],
];

const cacheKey = (agent, model) => `${agent}\n${model}`;

function refusalReason(text) {
  for (const [re, label] of REFUSALS) if (re.test(text)) return label;
  return null;
}

function fresh(cache, key, now) {
  if (!(cache instanceof Map)) return null;
  const hit = cache.get(key);
  return hit && now() - hit.at < CACHE_MS ? hit.result : null;
}

function store(cache, key, result, now) {
  if (cache instanceof Map) cache.set(key, { at: now(), result });
}

// One tiny prompt through the injected runner. `run` is
// (agent, model, prompt) -> { code, stdout, stderr } or a promise of it.
// Never throws: every failure mode comes back as { ok:false, reason, ms }.
export async function probeModel({ agent, model, run, timeoutMs = 60000, cache, now = Date.now } = {}) {
  const t0 = now();
  const ms = () => Math.max(0, now() - t0);
  if (typeof run !== "function") return { ok: false, reason: "no runner", ms: ms() };
  const name = typeof model === "string" && model.trim() ? model.trim() : null;
  if (!name) return { ok: false, reason: "no model", ms: ms() };
  const key = cacheKey(agent, name);
  const hit = fresh(cache, key, now);
  if (hit) return hit;

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    if (timer.unref) timer.unref();
  });
  let ran;
  try {
    ran = await Promise.race([Promise.resolve().then(() => run(agent, name, PROBE_PROMPT)), timeout]);
  } catch (e) {
    clearTimeout(timer);
    const result = { ok: false, reason: `runner error: ${e && e.message ? e.message : e}`, ms: ms() };
    store(cache, key, result, now);
    return result;
  }
  clearTimeout(timer);

  let result;
  if (ran && ran.timedOut) {
    result = { ok: false, reason: "timed out", ms: ms() };
  } else {
    const r = ran && typeof ran === "object" ? ran : {};
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    const refused = refusalReason(out);
    if (refused) {
      result = { ok: false, reason: refused, ms: ms() };
    } else if (r.code === 0 && /\bOK\b/.test(String(r.stdout ?? ""))) {
      result = { ok: true, reason: "", ms: ms() };
    } else if (r.code !== 0) {
      result = { ok: false, reason: `exit ${r.code ?? "?"}`, ms: ms() };
    } else {
      result = { ok: false, reason: "no OK in output", ms: ms() };
    }
  }
  store(cache, key, result, now);
  return result;
}

const DONE_STATUSES = new Set(["finished", "accepted"]);

// Newest model a finished/accepted job for `agent` ran on, from job-log
// records (constance-joblog.mjs readLog output). "unknown"/blank models
// don't count. Newest is max finishedAt, falling back to startedAt, with
// file order breaking ties. null when nothing qualifies.
export function lastWorkingModel(jobLogEntries, agent) {
  let best = null;
  let bestAt = -Infinity;
  for (const [i, e] of (Array.isArray(jobLogEntries) ? jobLogEntries : []).entries()) {
    if (!e || typeof e !== "object") continue;
    if (e.agent !== agent || !DONE_STATUSES.has(e.status)) continue;
    const m = typeof e.model === "string" ? e.model.trim() : "";
    if (!m || m === "unknown") continue;
    const at = Number.isFinite(e.finishedAt) ? e.finishedAt : (Number.isFinite(e.startedAt) ? e.startedAt : i);
    if (at >= bestAt) { bestAt = at; best = m; }
  }
  return best;
}

// Pick `wanted` when it probes clean; otherwise stay on `current` (or
// `lastWorking` when current is null). probe is called as
// probe({ agent, model }) and may be sync or async; results are cached per
// agent+model for CACHE_MS in `cache` (a Map) when one is passed.
export async function chooseModel({ agent, wanted, current, probe, lastWorking = null, cache, now = Date.now } = {}) {
  const w = typeof wanted === "string" && wanted.trim() ? wanted.trim() : null;
  const c = typeof current === "string" && current.trim() ? current.trim() : null;
  const fallback = lastWorking && typeof lastWorking === "string" && lastWorking.trim() ? lastWorking.trim() : null;
  if (w === c) return { model: w, switched: false, note: "" };
  if (!w) return { model: c ?? fallback, switched: false, note: "" };
  if (typeof probe !== "function") return { model: c ?? fallback, switched: false, note: `${w} not tested: no probe` };

  const key = cacheKey(agent, w);
  let r = fresh(cache, key, now);
  if (!r) {
    try {
      r = await probe({ agent, model: w });
    } catch (e) {
      r = { ok: false, reason: `probe error: ${e && e.message ? e.message : e}` };
    }
    if (r && typeof r === "object") store(cache, key, { ok: !!r.ok, reason: String(r.reason ?? ""), ms: Number.isFinite(r.ms) ? r.ms : 0 }, now);
  }

  if (r && r.ok) return { model: w, switched: w !== c, note: w !== c ? `switched to ${w}` : "" };
  const reason = (r && r.reason) || "failed a test";
  const stayed = c ?? fallback;
  if (stayed) {
    return { model: stayed, switched: stayed !== c, note: `stayed on ${stayed}: ${w} failed a test (${reason})` };
  }
  return { model: null, switched: false, note: `${w} failed a test (${reason}); no known-good model` };
}
