// Smart lead pick: which agent should run Constance's own planning brain, and which of its
// models she should lead with. Two pure functions, everything injected:
//
//   defaultBrain(settings, detected) -> { brain, why, needsConfirm }
//     detected = [{ agent, plan: { id, priceUsdMonth } | null, signedIn, sandboxReady }]
//     An owner-set settings.constanceBrain is returned unchanged and never overridden
//     (needsConfirm false). Otherwise the signed-in agent with the largest detected plan by
//     priceUsdMonth wins (unknown plans count as 0; ties go to claude, the safe default).
//     Nothing detected -> claude, why "no plan detected". Any automatic pick asks for the
//     owner's confirmation once, unless settings.constanceBrainConfirmed is true.
//
//   leadModel(brain, live, settings, ctx) -> { id, name, why, options }
//     settings.constanceBrainModel wins while it is still live (by id or name); a gone
//     override is said so and falls back. Otherwise the brain's catalog lead defaults are
//     tried in order — catalog.agents.<id>.preference.lead from model-catalog.json — each
//     only when live lists it (matched by name or id, effort suffixes ignored). A default
//     whose quota pool is >=80% used on any window (ctx.pools) is skipped for the next
//     preference. No live default -> the first live model, saying so; no live list at all
//     -> id null, why "no live model list for <brain>".
//
// Documented example of catalog.agents.<id>.preference.lead (the real list lives in
// model-catalog.json, never in code): antigravity lead = ["Claude Opus 5.5 (thinking)",
// "Gemini 4 Neon", "Orchestrator"] — the second entry is the pick while the Claude/GPT
// pool is low, and Orchestrator stays in the options for the picker. claude/copilot lead =
// ["Opus 5.5"], codex = ["GPT-6.2 Astra"], grok = ["Grok 4.7"].

// Only these agents can hold her brain; order is the tie-break order (claude first).
const LEAD_CANDIDATES = ["claude", "codex", "grok", "antigravity", "copilot"];

export function defaultBrain(settings = {}, detected = []) {
  const chosen = settings?.constanceBrain;
  if (chosen) {
    return { brain: chosen, why: `settings.constanceBrain is "${chosen}"; the owner's pick is never overridden`, needsConfirm: false };
  }
  const confirmed = settings?.constanceBrainConfirmed === true;
  const list = Array.isArray(detected) ? detected : [];
  const eligible = LEAD_CANDIDATES
    .map((id) => list.find((d) => d && d.agent === id))
    .filter((d) => d && d.signedIn);
  if (!eligible.length) {
    return { brain: "claude", why: "no plan detected", needsConfirm: !confirmed };
  }
  const price = (d) => (d.plan && Number.isFinite(d.plan.priceUsdMonth) ? d.plan.priceUsdMonth : 0);
  let best = eligible[0], bestPrice = price(best), tied = 1;
  for (const d of eligible.slice(1)) {
    const p = price(d);
    if (p > bestPrice) { best = d; bestPrice = p; tied = 1; }
    else if (p === bestPrice) tied++;
  }
  const usd = bestPrice > 0 ? `$${bestPrice}/mo` : "no paid plan";
  const why = tied > 1
    ? `${best.agent} wins the tie at ${usd} (largest detected plan)`
    : `${best.agent} has the largest detected plan (${usd})`;
  return { brain: best.agent, why, needsConfirm: !confirmed };
}

// --- name matching: canon ignores case, dashes/underscores, "(Thinking)"-style effort
// suffixes and dots inside numbers, mirroring bin/model-catalog.mjs so a catalog name and
// a live id/name line up ("Claude Opus 5.5 (thinking)" == "claude-opus-5-5-thinking").
// "extra" is agy's display name for the xhigh level on Neon and Hydrogen
// (antigravity.google/docs/models, checked 2026-11-30), same as model-catalog.mjs.
const EFFORT = "(?:low|medium|high|xhigh|max|thinking|extra)";
const canon = (s) => String(s ?? "")
  .toLowerCase()
  .replace(new RegExp(`\\((?:${EFFORT})\\)`, "g"), " ")
  .replace(/[-_]+/g, " ")
  .replace(/(\d)\.(?=\d)/g, "$1 ")
  .replace(new RegExp(`\\s${EFFORT}\\s*$`), " ")
  .replace(/\s+/g, " ")
  .trim();

// A catalog/live name may carry a family prefix the other side lacks ("Opus 5.5" vs
// "Claude Opus 5.5", id "claude-opus-5-5"): equality or a word-boundary suffix either way.
const canonMatch = (a, b) => {
  const x = canon(a), y = canon(b);
  if (!x || !y) return false;
  return x === y || x.endsWith(` ${y}`) || y.endsWith(` ${x}`);
};
const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

const liveNameMatch = (prefName, entry) =>
  canonMatch(prefName, entry?.name) || canonMatch(prefName, entry?.id);

// --- pools: ctx.pools may be a limits array ({title, percent}), a {pool: [used,...]} map,
// or nested mixes; every leaf number becomes a {label, pct} window (pct as a 0..1 fraction,
// values > 1 read as percents). A pool is "low" when any of its windows is >= 0.8 used.
const PCT_KEYS = ["percent", "used", "value", "pct", "fraction"];
const LABEL_KEYS = ["pool", "name", "title", "label", "id"];
const asPct = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return n > 1 ? n / 100 : n;
};
const windowLabel = (o, fallback) => {
  for (const k of LABEL_KEYS) if (o && typeof o[k] === "string" && o[k].trim()) return o[k];
  return fallback || null;
};
function* walkPools(node, label) {
  if (node == null) return;
  if (typeof node === "number" || typeof node === "string") {
    const p = asPct(node);
    if (p != null && label) yield { label, pct: p };
    return;
  }
  if (Array.isArray(node)) {
    for (const it of node) {
      if (it && typeof it === "object" && !Array.isArray(it)) {
        const pct = PCT_KEYS.map((k) => asPct(it[k])).find((v) => v != null);
        if (pct != null) {
          yield { label: windowLabel(it, label), pct };
          continue;
        }
      }
      yield* walkPools(it, label);
    }
    return;
  }
  if (typeof node === "object") {
    const pct = PCT_KEYS.map((k) => asPct(node[k])).find((v) => v != null);
    if (pct != null) {
      yield { label: windowLabel(node, label), pct };
      return;
    }
    const self = windowLabel(node, label);
    for (const [k, v] of Object.entries(node)) {
      if (PCT_KEYS.includes(k)) continue;
      yield* walkPools(v, self || k);
    }
  }
}

const safeRe = (src) => {
  try { return new RegExp(src, "i"); } catch { return null; }
};

// Which catalog pool a preferred model name draws from: the catalog model's own `pool`
// field resolved through agents.<id>.pools, else the first pool whose `match` regex fits
// the name, else null (unknown pool is never treated as low).
function poolFor(prefName, agentCat) {
  const models = Array.isArray(agentCat?.models) ? agentCat.models : [];
  const cat = models.find((m) => m && typeof m === "object" &&
    (canonMatch(prefName, m.name) || (Array.isArray(m.ids) && m.ids.some((id) => canonMatch(prefName, id)))));
  const pools = Array.isArray(agentCat?.pools) ? agentCat.pools : [];
  if (cat) {
    if (!cat.pool) return null;
    return pools.find((p) => p && p.id === cat.pool) || { id: cat.pool };
  }
  const re = pools.map((p) => ({ p, re: p && typeof p.match === "string" ? safeRe(p.match) : null }))
    .find(({ re }) => re && re.test(String(prefName)));
  return re ? re.p : null;
}

function poolIsLow(pool, poolsNode) {
  if (!pool || poolsNode == null) return false;
  const idC = canon(pool.id), nameC = canon(pool.name);
  const re = typeof pool.match === "string" ? safeRe(pool.match) : null;
  for (const w of walkPools(poolsNode, null)) {
    if (w.pct < 0.8 || !w.label) continue;
    const lab = canon(w.label);
    if ((idC && (lab === idC || lab.startsWith(`${idC} `) || lab.endsWith(` ${idC}`))) ||
        (nameC && (lab === nameC || lab.startsWith(`${nameC} `) || lab.endsWith(` ${nameC}`))) ||
        (re && re.test(String(w.label)))) return true;
  }
  return false;
}

export function leadModel(brain, live, settings = {}, ctx = {}) {
  const brainId = typeof brain === "string" ? brain : brain?.id || "claude";
  const entries = (Array.isArray(live) ? live : [])
    .map((e) => (typeof e === "string" ? { id: e, name: e } : e))
    .filter((e) => e && typeof e === "object" && e.state !== "unavailable");
  const options = entries.map((e) => ({ id: e.id ?? null, name: e.name ?? e.id ?? null }));
  if (!entries.length) {
    return { id: null, name: null, why: `no live model list for ${brainId}`, options };
  }

  const want = settings?.constanceBrainModel;
  let gone = "";
  if (want) {
    const hit = entries.find((e) => same(e.id, want) || same(e.name, want));
    if (hit) {
      return { id: hit.id ?? null, name: hit.name ?? hit.id ?? null, why: `settings.constanceBrainModel "${want}"`, options };
    }
    gone = `settings.constanceBrainModel "${want}" is not on the live list; `;
  }

  const agentCat = ctx?.catalog?.agents?.[brainId] || null;
  const prefs = (Array.isArray(agentCat?.preference?.lead) ? agentCat.preference.lead : [])
    .filter((p) => typeof p === "string" && p.trim());
  const skippedLow = [];
  for (const pref of prefs) {
    const hit = entries.find((e) => liveNameMatch(pref, e));
    if (!hit) continue;
    if (poolIsLow(poolFor(pref, agentCat), ctx?.pools)) {
      skippedLow.push(pref);
      continue;
    }
    const why = gone +
      (skippedLow.length ? `${skippedLow.join(", ")} skipped: its quota pool is >=80% used; ` : "") +
      `catalog lead preference "${pref}"`;
    return { id: hit.id ?? null, name: hit.name ?? hit.id ?? null, why, options };
  }

  const first = entries[0];
  const why = gone +
    (prefs.length ? "no catalog lead default is live" : "no catalog lead preference for this brain") +
    (skippedLow.length ? ` (${skippedLow.join(", ")} skipped: pool >=80% used)` : "") +
    "; using the first live model";
  return { id: first.id ?? null, name: first.name ?? first.id ?? null, why, options };
}
