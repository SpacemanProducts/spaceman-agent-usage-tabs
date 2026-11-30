// Constance's plan-aware worker router: which agent/model a delegated job runs
// on, given the lead's plan, the live pool readings and the model catalog.
// Today judge() refuses the lead's own agent outright ("it is her brain right
// now"); this router adds the one exception the plan allows — on a large plan
// the lead agent may also run workers, on its cheap routine/hard models, while
// plan and review always stay on the lead's own model. Pure functions; every
// fact (plan, pools, catalog, live lists, clock) is injected, so tests need no
// CLI, no fs and no network.
//
//   routeJob(task, ctx, now) -> { agent, model, pool, why } | { agent: null, why }
//
//   task = { kind: "routine" | "hard" | "review" | "plan", files }
//   ctx  = {
//     lead:    { agent, model, plan: { id, windows, priceUsdMonth } },
//     pools:   [{ agent, pool, window: "5h"|"weekly"|"monthly"|credits", used 0..1, resetsAt }],
//     catalog: model-catalog.json shape — agents.<id>.models[] with
//              { name, pool, tier } plus preference.{lead,hard,routine} names,
//     freeAgents: [{ agent, free: true, slotsFree }],
//     live:    { <agent>: [model names live right now] },
//     reserve: fraction of every window kept back from workers (default 0.2),
//     now:     optional clock override (ms), else the `now` argument/Date.now()
//   }
//
// Rules:
//   - plan and review never leave the lead's own model.
//   - routine/hard may use the lead agent only on a large plan (see
//     planIsLarge); routine takes the cheapest live routine model whose pool
//     has room, hard takes the designated hard model the same way.
//   - A pool is usable only when EVERY window reported for it is below
//     (1 - reserve) used — a plan with only weekly/monthly/credits windows is
//     paced on exactly those; no 5-hour window is ever assumed. The pool the
//     lead's own model draws from keeps an extra reserve for her brain calls,
//     so workers may only use it below (1 - 2 * reserve).
//   - The lead's room that resets within WASTE_WINDOW_MS would go to waste, so
//     it is preferred: expiring-room pools win the model pick, and free agents
//     only get work when no lead pool/model fits (they "get less" then).
//   - Free agents (free:true, slotsFree>0) take whatever the lead can't, in
//     input order. A model is chosen only when the live list names it — a
//     model not listed live is never chosen, and a fact that can't be read
//     comes back as "unknown" with the reason in `why`, never a guess.

export const DEFAULT_RESERVE = 0.2;
export const WASTE_WINDOW_MS = 2 * 60 * 60 * 1000;   // lead room resetting inside this would go to waste
export const LARGE_PLAN_USD_MONTH = 100;             // priceUsdMonth at/above this counts as a large plan

const isObj = (x) => x !== null && typeof x === "object";
const lc = (s) => String(s ?? "").trim().toLowerCase();
const clamp01 = (n) => Math.max(0, Math.min(1, n));
const pct = (u) => `${Math.round(clamp01(u) * 100)}%`;
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

// A plan is "large" — allowed to spend on worker copies of itself — when its
// price clears LARGE_PLAN_USD_MONTH or the data flags it (plan.large /
// plan.workers). Plan facts like which plan ids are large live in
// model-catalog.json, not here. Anything else (missing, unreadable, cheap)
// is not large: the lead's agent stays brain-only and workers come from
// freeAgents.
export function planIsLarge(plan) {
  if (!isObj(plan)) return false;
  if (plan.large === true || plan.workers === true) return true;
  const price = Number(plan.priceUsdMonth);
  return Number.isFinite(price) && price >= LARGE_PLAN_USD_MONTH;
}

// catalog.agents is a map keyed by id in model-catalog.json; accept an array
// of {id, ...} too so either shape works.
function catalogAgent(catalog, id) {
  const agents = catalog?.agents;
  if (Array.isArray(agents)) return agents.find((a) => isObj(a) && lc(a.id) === lc(id)) || null;
  if (isObj(agents)) {
    if (isObj(agents[id])) return agents[id];
    const key = Object.keys(agents).find((k) => lc(k) === lc(id));
    return key ? agents[key] : null;
  }
  return null;
}

const catalogModels = (entry) => (Array.isArray(entry?.models) ? entry.models : [])
  .filter((m) => isObj(m) && typeof m.name === "string" && m.name.trim());

// preference.{lead,hard,routine} may be one name or a list; normalize to names.
const prefNames = (entry, kind) => asArray(entry?.preference?.[kind])
  .map((n) => (isObj(n) ? n.name : n)).filter((n) => typeof n === "string" && n.trim());

// Which pool the lead's own model draws from, per the catalog. null = unknown
// (the catalog doesn't list the model, so no pool can be blamed or reserved).
function leadModelPool(catalog, agentId, modelName) {
  if (!modelName) return null;
  const hit = catalogModels(catalogAgent(catalog, agentId))
    .find((m) => lc(m.name) === lc(modelName) || lc(m.id) === lc(modelName));
  return hit && typeof hit.pool === "string" && hit.pool.trim() ? hit.pool.trim() : null;
}

// One pool's windows rolled up: usable only when every reported window is a
// finite 0..1 reading below `cap`; fullest is the window closest to the cap
// (the one that decides); waste marks room that resets within WASTE_WINDOW_MS;
// unknown marks a window whose used reading can't be trusted at all.
function poolStats(rows, cap, now) {
  const out = { usable: false, fullest: null, waste: false, unknown: false, blocker: null };
  if (!rows.length) { out.blocker = "no reading"; return out; }
  let worst = -1;
  for (const r of rows) {
    const raw = r?.used;
    const used = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
    const ok = Number.isFinite(used);
    if (!ok) { out.unknown = true; out.blocker = r; continue; }
    const u = clamp01(used);
    if (u > worst) { worst = u; out.fullest = { window: r.window ?? "unknown", used: u, resetsAt: r.resetsAt ?? null }; }
    const resets = new Date(String(r?.resetsAt || "")).getTime();
    if (Number.isFinite(resets) && resets > now && resets <= now + WASTE_WINDOW_MS && u < 1) out.waste = true;
    if (u >= cap) out.blocker = r;
  }
  out.usable = !out.unknown && worst >= 0 && worst < cap;
  if (!out.fullest) out.fullest = { window: "unknown", used: null, resetsAt: null };
  return out;
}

// Group a ctx.pools list into per-pool stats for one agent. `capFor(pool)`
// supplies the usable threshold — the lead's own model pool gets the tighter
// one so the reserve stays hers.
function poolsFor(ctx, agentId, capFor, now) {
  const groups = new Map();   // lc(pool) -> { display, rows }
  for (const e of Array.isArray(ctx?.pools) ? ctx.pools : []) {
    if (!isObj(e) || lc(e.agent) !== lc(agentId)) continue;
    const key = lc(e.pool);
    if (!groups.has(key)) groups.set(key, { display: typeof e.pool === "string" && e.pool.trim() ? e.pool.trim() : "unknown", rows: [] });
    groups.get(key).rows.push(e);
  }
  const stats = new Map();
  for (const [key, g] of groups) stats.set(key, { display: g.display, ...poolStats(g.rows, capFor(g.display, key), now) });
  return stats;
}

const tierRank = (m) => { const t = Number(m?.tier); return Number.isFinite(t) ? t : Infinity; };

// Ordered worker-model candidates for the lead agent on `kind`: the catalog's
// preference list first (cheapest tier first for routine, listed order for
// hard), then every other catalog model (cheapest-first for routine,
// strongest-first for hard), the lead's own model always excluded — workers
// never burn the brain's model. Stable: catalog order breaks ties.
function modelCandidates(entry, kind, leadModelName) {
  const models = catalogModels(entry);
  const byName = new Map(models.map((m) => [lc(m.name), m]));
  const isLead = (m) => lc(m.name) === lc(leadModelName);
  const pref = prefNames(entry, kind).map((n) => byName.get(lc(n))).filter((m) => m && !isLead(m));
  const rest = models.filter((m) => !pref.includes(m) && !isLead(m));
  const byTier = (a, b) => tierRank(a) - tierRank(b);
  const ordered = kind === "hard"
    ? [...pref, ...rest.sort((a, b) => tierRank(b) - tierRank(a) || byTier(a, b))]
    : [...pref.sort(byTier), ...rest.sort(byTier)];
  // Prefer pools whose room resets soon (use it or lose it), keeping order inside.
  return (stats) => {
    const waste = (m) => stats.get(lc(m.pool))?.waste === true;
    return [...ordered.filter(waste), ...ordered.filter((m) => !waste(m))];
  };
}

// Pick the lead agent's worker model for `kind`, or null with a plain reason.
// A candidate needs: a catalog pool, that pool usable under its cap, and the
// model name on the agent's live list.
function pickLeadWorker(ctx, agentId, kind, stats, leadModelName) {
  const entry = catalogAgent(ctx?.catalog, agentId);
  if (!entry) return { pick: null, reason: `the catalog has no entry for ${agentId}` };
  const models = catalogModels(entry);
  if (!models.length) return { pick: null, reason: `the catalog lists no models for ${agentId}` };
  const live = new Set(asArray(ctx?.live?.[agentId]).map(lc));
  if (!live.size) return { pick: null, reason: `no live model list for ${agentId}, so no model can be proven live` };
  const ordered = modelCandidates(entry, kind, leadModelName)(stats);
  let sawLive = false, sawPool = false;
  for (const m of ordered) {
    const poolKey = lc(m.pool);
    const st = stats.get(poolKey);
    if (!st || st.display === "unknown" || !poolKey) continue;
    sawPool = true;
    if (!live.has(lc(m.name))) continue;
    sawLive = true;
    if (!st.usable) continue;
    return { pick: { agent: agentId, model: m.name, pool: st.display, window: st.fullest?.window ?? "unknown", used: st.fullest?.used ?? null, waste: st.waste }, reason: "" };
  }
  if (!sawPool) return { pick: null, reason: `no catalog model maps to a reported pool` };
  if (!sawLive) return { pick: null, reason: `none of ${agentId}'s catalog models with a reported pool are on its live list` };
  return { pick: null, reason: `every pool with a live model is at or over its reserve line` };
}

// The fullest unusable lead pool — the window that "decided" when workers
// can't use the lead's plan — for the why line.
function tightestPool(stats) {
  let best = null;
  for (const st of stats.values()) {
    if (st.usable || st.fullest?.used == null) continue;
    if (!best || st.fullest.used > best.fullest.used) best = st;
  }
  return best;
}

const poolWhy = (st) => `${st.display} pool ${pct(st.fullest?.used)} of ${st.fullest?.window ?? "unknown"} used`;

// A free agent's model: the catalog's preference for the kind when the live
// list carries it, else the first live name, else "unknown" — never a guess.
function freeModel(ctx, agentId, kind) {
  const entry = catalogAgent(ctx?.catalog, agentId);
  const live = asArray(ctx?.live?.[agentId]);
  const liveLc = new Set(live.map(lc));
  for (const n of [...prefNames(entry, kind), ...prefNames(entry, "routine"), ...prefNames(entry, "hard")]) {
    if (liveLc.has(lc(n))) return n;
  }
  const first = live.find((n) => typeof n === "string" && n.trim());
  return first || "unknown";
}

const firstFree = (ctx) => (Array.isArray(ctx?.freeAgents) ? ctx.freeAgents : [])
  .find((f) => isObj(f) && f.free === true && Number(f.slotsFree) > 0 && typeof f.agent === "string" && f.agent.trim()) || null;

// routeJob(task, ctx, now) — see the header for the shapes. `now` may also
// arrive as ctx.now; either way it is a plain ms timestamp for resetsAt math.
export function routeJob(task, ctx = {}, now) {
  const at = Number.isFinite(now) ? now : Number.isFinite(ctx?.now) ? ctx.now : Date.now();
  const kind = ["routine", "hard", "review", "plan"].includes(task?.kind) ? task.kind : "routine";
  const lead = isObj(ctx?.lead) ? ctx.lead : {};
  const leadAgent = typeof lead.agent === "string" && lead.agent.trim() ? lead.agent.trim() : null;
  const leadModel = typeof lead.model === "string" && lead.model.trim() ? lead.model.trim() : null;
  const reserve = Number.isFinite(Number(ctx?.reserve)) ? clamp01(Number(ctx.reserve)) : DEFAULT_RESERVE;

  // plan and review are judgment calls: they never leave the lead's own model,
  // whatever the pools say.
  if (kind === "plan" || kind === "review") {
    if (!leadAgent || !leadModel) return { agent: null, why: `no lead agent/model to keep ${kind} on` };
    const pool = leadModelPool(ctx?.catalog, leadAgent, leadModel) || "unknown";
    return { agent: leadAgent, model: leadModel, pool, why: `${kind} stays with the lead's own model ${leadModel}${pool === "unknown" ? " (its pool is unknown)" : ` on the ${pool} pool`}` };
  }

  // routine / hard: the lead agent may take worker copies only on a large
  // plan, and only through models whose every pool window is under the cap.
  const leadPool = leadAgent ? leadModelPool(ctx?.catalog, leadAgent, leadModel) : null;
  const capFor = (display) => (leadPool && lc(display) === lc(leadPool) ? Math.max(0, 1 - 2 * reserve) : 1 - reserve);
  const stats = leadAgent ? poolsFor(ctx, leadAgent, capFor, at) : new Map();
  let leadWhy = "";

  if (leadAgent && planIsLarge(lead.plan)) {
    const { pick, reason } = pickLeadWorker(ctx, leadAgent, kind, stats, leadModel);
    if (pick) {
      const w = pick.waste ? "; its room resets within 2h, so it is used before it is lost" : "";
      return { agent: pick.agent, model: pick.model, pool: pick.pool,
        why: `${poolWhy({ display: pick.pool, fullest: { window: pick.window, used: pick.used } })}; ${kind} work goes to ${pick.model}${w}` };
    }
    leadWhy = reason;
  } else if (leadAgent) {
    leadWhy = `plan ${lead.plan?.id ? `"${lead.plan.id}" ` : ""}is not large, so ${leadAgent} stays brain-only`;
  } else {
    leadWhy = "no lead agent";
  }

  // Free agents take what the lead can't: tight pools, a small plan, or a lead
  // with nothing live. The fullest lead pool (if any) is what decided.
  const tight = tightestPool(stats);
  const decider = tight ? `${poolWhy(tight)}; ` : "";
  const free = firstFree(ctx);
  if (free) {
    const model = freeModel(ctx, free.agent, kind);
    const extra = leadWhy ? ` (${leadWhy})` : "";
    return { agent: free.agent, model, pool: "free",
      why: `${decider}${kind} work goes to free agent ${free.agent}${model === "unknown" ? "" : ` on ${model}`}${extra}` };
  }

  const noFree = "no free agent has a slot";
  if (tight) return { agent: null, why: `${decider}${noFree}; ${leadWhy || "the lead can't take it either"}` };
  return { agent: null, why: `${leadWhy}; ${noFree}` };
}
