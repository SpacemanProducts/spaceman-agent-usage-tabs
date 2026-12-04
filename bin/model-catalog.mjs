// The model catalog (model-catalog.json, schemaVersion 1): per-agent plans, pools, curated
// models with tiers/removal dates, role preferences and free windows. This module is the
// loader plus the ranking logic; every fact lives in the JSON so plans and models can be
// checked and corrected without touching code — nothing here guesses a plan, model, limit
// or reset time. Pure except loadCatalog's one file read: paths, `now` and lists are all
// injected so tests need no real CLI and never touch the real home folder.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const toMs = (now) => {
  if (now == null) return Date.now();
  if (now instanceof Date) return now.getTime();
  if (typeof now === "string") return Date.parse(now);
  const n = Number(now);
  return Number.isFinite(n) ? n : Date.now();
};

// Names and ids compare the same way: lowercase, dashes/underscores/parens-effort and
// dots-inside-numbers flattened, and a trailing effort word (-low/-medium/-high/-xhigh/
// -max/-thinking, "(High)", "(Thinking)", "(Extra)" — agy's name for the xhigh level on
// Neon and Hydrogen per antigravity.google/docs/models, checked 2026-11-30) ignored —
// so "gemini-4-hydrogen-high" and "Gemini 4 Hydrogen (High)" both canon to
// "gemini 4 hydrogen".
const EFFORT = "(?:low|medium|high|xhigh|max|thinking|extra)";
const canon = (s) => String(s ?? "")
  .toLowerCase()
  .replace(new RegExp(`\\((?:${EFFORT})\\)`, "g"), " ")
  .replace(/[-_]+/g, " ")
  .replace(/(\d)\.(?=\d)/g, "$1 ")
  .replace(new RegExp(`\\s${EFFORT}\\s*$`), " ")
  .replace(/\s+/g, " ")
  .trim();

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The version number inside a display name or id: "Gemini 4.1 Hydrogen" -> "4.1",
// "gpt-oss-120b-medium" -> "120b", "Orchestrator Carbon" -> null.
const versionOf = (s) => {
  const m = String(s ?? "").match(/\d+(?:\.\d+)*[a-z]?/i);
  return m ? m[0].toLowerCase() : null;
};

// Family key: the canon name minus its version, so "Gemini 4 Hydrogen" and a hypothetical
// live "Gemini 4.1 Hydrogen" share "gemini hydrogen". Used only to place unknown live
// models next to their catalog family; catalog `family`/`version` fields stay descriptive.
const familyKeyOf = (display) => {
  const c = canon(display);
  const v = versionOf(display);
  if (!v) return c;
  return c.replace(new RegExp(`\\b${escRe(canon(v))}\\b`), " ").replace(/\s+/g, " ").trim();
};

// "Gemini 4 Hydrogen" -> "Gemini Hydrogen": the family name without its version.
const familyDisplay = (display) => {
  const v = versionOf(display);
  const d = String(display ?? "").trim();
  if (!v) return d;
  return d.replace(new RegExp(escRe(v), "i"), "").replace(/\s+/g, " ").trim() || d;
};

const versionParts = (v) => String(v).split(/[.\s]+/).map((p) => parseInt(p, 10) || 0);
const cmpVersion = (a, b) => {
  const pa = versionParts(a), pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
};

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// loadCatalog() runs several times per status poll; the file only changes on
// disk, so keep the last parse per path keyed by the stat that produced it.
// A changed mtime or size misses at once and re-reads.
const catalogCache = new Map();

// Reads model-catalog.json (default: ../model-catalog.json next to this module). A missing
// or bad file is never fatal: it returns an empty catalog plus an `error` string.
export function loadCatalog(file) {
  const target = file == null
    ? fileURLToPath(new URL("../model-catalog.json", import.meta.url))
    : file instanceof URL ? fileURLToPath(file) : String(file);
  let st;
  try { st = fs.statSync(target); } catch {
    // Let readFileSync produce the same "cannot read" error as before; an
    // absent file is never cached, so creating it is seen on the next call.
    try { fs.readFileSync(target, "utf8"); } catch (e) { return { agents: {}, error: `cannot read model catalog: ${e.message}` }; }
  }
  if (st) {
    const hit = catalogCache.get(target);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;
  }
  let raw;
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch (e) {
    return { agents: {}, error: `cannot read model catalog: ${e.message}` };
  }
  let result;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data))
      result = { agents: {}, error: "model catalog is not a JSON object" };
    else {
      if (!data.agents || typeof data.agents !== "object" || Array.isArray(data.agents)) data.agents = {};
      result = data;
    }
  } catch (e) {
    result = { agents: {}, error: `model catalog is not valid JSON: ${e.message}` };
  }
  if (st) catalogCache.set(target, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

// The catalog's plans for one agent, verbatim — [] when the agent or file has none.
// Callers show "unknown" with a plain reason rather than guessing.
export function plansFor(agentId, catalog) {
  const agent = catalog?.agents?.[agentId];
  return agent && Array.isArray(agent.plans) ? agent.plans : [];
}

// "Model data last checked <date>, over 14 days ago" once the oldest checkedOn (top level
// or any agent's) is more than 14 days old; "" while the data is fresh or undated.
export function staleNote(catalog, now = Date.now()) {
  const t = toMs(now);
  const dates = [catalog?.checkedOn];
  for (const a of Object.values(catalog?.agents || {})) dates.push(a?.checkedOn);
  let oldest = null, oldestMs = Infinity;
  for (const d of dates) {
    if (typeof d !== "string") continue;
    const ms = Date.parse(d.length === 10 ? `${d}T00:00:00Z` : d);
    if (Number.isFinite(ms) && ms < oldestMs) { oldestMs = ms; oldest = d; }
  }
  if (oldest === null || t - oldestMs <= 14 * 86400000) return "";
  return `Model data last checked ${oldest}, over 14 days ago`;
}

// The catalog model a live list entry refers to, by id or name, case-insensitive, with
// effort suffixes ignored on both sides. Accepts {id,name} or a bare string; returns the
// catalog model object or null.
export function matchModel(catalogModels, liveEntry) {
  const list = Array.isArray(catalogModels) ? catalogModels : [];
  const live = typeof liveEntry === "string" ? { id: liveEntry, name: liveEntry } : liveEntry || {};
  const keys = new Set([canon(live.id), canon(live.name)].filter(Boolean));
  if (!keys.size) return null;
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const names = [m.name, ...(Array.isArray(m.ids) ? m.ids : [])];
    if (names.some((n) => keys.has(canon(n)))) return m;
  }
  return null;
}

const TIER_ORDER = ["lead", "hard", "routine", "cheap"];

// The unexpired free window covering a live entry (matched on the live id/name or the
// catalog name), or null. An expired or undated window covers nothing.
const freeWindowFor = (freeWindows, e, cat, t) => {
  const keys = new Set([canon(e?.id), canon(e?.name), canon(cat?.name)].filter(Boolean));
  for (const fw of freeWindows) {
    if (!fw || typeof fw !== "object") continue;
    const k = canon(fw.model);
    if (!k || !keys.has(k)) continue;
    const ms = typeof fw.until === "string" ? Date.parse(fw.until) : NaN;
    if (!Number.isFinite(ms) || ms <= t) continue;
    return { until: String(fw.until), note: typeof fw.note === "string" ? fw.note : "" };
  }
  return null;
};

const freeSuffix = (free) => (free ? `; free until ${free.until}${free.note ? ` (${free.note})` : ""}` : "");

// Ranks an agent's live model list against the catalog. The live list always wins: only
// live entries come back, catalog models absent from it drop out, and a model past its
// removal date survives only because it is still live (flagged removing:true). Order:
// the agent's preference list for `role` first, then catalog order within tier; a live
// model the catalog doesn't know but whose family it does ranks directly above the older
// family member when its version is newer, else right after the family. Every result
// carries `why` saying exactly where its rank came from.
export function rankModels(agentId, liveList, catalog, { now, role = "lead" } = {}) {
  const t = toMs(now);
  // `catalog` is the whole file; an agent entry passed directly also works.
  const agent = catalog?.agents?.[agentId] || (Array.isArray(catalog?.models) ? catalog : null);
  const models = Array.isArray(agent?.models) ? agent.models : [];
  const prefs = Array.isArray(agent?.preference?.[role]) ? agent.preference[role] : [];
  const prefKeys = prefs.map((p) => canon(p));
  const pools = Array.isArray(agent?.pools) ? agent.pools : [];
  const freeWindows = Array.isArray(agent?.freeWindows) ? agent.freeWindows : [];
  const day = isoDay(t);

  // familyKey -> { max version, display name, sample catalog name } across catalog models.
  const fams = new Map();
  models.forEach((m) => {
    if (!m || typeof m !== "object") return;
    const display = String(m.name || (Array.isArray(m.ids) ? m.ids[0] : "") || "");
    const fk = familyKeyOf(display);
    if (!fk) return;
    const v = versionOf(display);
    const f = fams.get(fk) || { max: null, display: familyDisplay(display), sample: m.name || display };
    if (v && (f.max === null || cmpVersion(v, f.max) > 0)) f.max = v;
    fams.set(fk, f);
  });

  const live = (Array.isArray(liveList) ? liveList : [])
    .map((e) => (typeof e === "string" ? { id: e, name: e } : e))
    .filter((e) => e && typeof e === "object" && e.state !== "unavailable")
    .map((e, i) => ({ ...e, liveIdx: i }));

  const matched = [], unknowns = [];
  for (const e of live) {
    const display = String(e.name || e.id || "");
    const cat = matchModel(models, e);
    const free = freeWindowFor(freeWindows, e, cat, t);
    if (!cat) {
      const fk = familyKeyOf(display);
      const v = versionOf(display);
      const fam = fams.get(fk);
      unknowns.push({ e, display, fk, v, fam, free, liveIdx: e.liveIdx,
        newer: !!(fam && v && fam.max && cmpVersion(v, fam.max) > 0) });
      continue;
    }
    const catIdx = models.indexOf(cat);
    const prefIdx = prefKeys.findIndex((k) => k && (k === canon(cat.name) || k === canon(e.name) || k === canon(e.id)));
    const tierIdx = TIER_ORDER.indexOf(cat.tier);
    const removal = typeof cat.removal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cat.removal) ? cat.removal : null;
    matched.push({ e, display, cat, catIdx, prefIdx, tierIdx, removal, removing: !!(removal && removal < day), free, liveIdx: e.liveIdx });
  }

  const tierKey = (m) => (m.prefIdx >= 0 ? m.prefIdx : (m.tierIdx < 0 ? TIER_ORDER.length : m.tierIdx));
  matched.sort((a, b) =>
    (a.prefIdx >= 0 ? 0 : 1) - (b.prefIdx >= 0 ? 0 : 1) ||
    tierKey(a) - tierKey(b) || a.catIdx - b.catIdx || a.liveIdx - b.liveIdx);

  const poolName = (m) => {
    const p = pools.find((x) => x && x.id === m.pool);
    return p ? String(p.name || p.id) : null;
  };
  const base = (m) => ({
    id: m.e.id ?? null,
    name: m.display || null,
    catalogName: m.cat?.name ?? null,
    tier: m.cat?.tier ?? null,
    pool: m.cat?.pool ?? null,
    poolName: poolName(m.cat || {}),
    family: m.fam?.display || (m.cat ? familyDisplay(m.display) : null),
    removing: !!m.removing,
    freeUntil: m.free?.until ?? null,
    freeNote: m.free?.note || null,
    why: "",
  });

  // Internal results keep _fk so unknown live models can be spliced next to their family.
  const results = matched.map((m) => {
    const r = base(m);
    r._fk = familyKeyOf(m.display);
    if (m.prefIdx >= 0) r.why = `catalog preference #${m.prefIdx + 1} for ${role}`;
    else r.why = `tier "${m.cat.tier || "unknown"}"; not in the ${role} preference list`;
    if (m.removing) r.why += `; past its ${m.removal} removal date but still listed live`;
    r.why += freeSuffix(m.free);
    return r;
  });

  // Group unknowns by catalog family; newer-than-catalog goes above the family's first
  // member, the rest right after its last. No-family unknowns keep live order at the end.
  const byFam = new Map(), noFam = [];
  for (const u of unknowns) {
    if (u.fam) {
      if (!byFam.has(u.fk)) byFam.set(u.fk, []);
      byFam.get(u.fk).push(u);
    } else noFam.push(u);
  }
  const verDesc = (a, b) => (b.v && a.v ? cmpVersion(b.v, a.v) : b.v ? 1 : a.v ? -1 : 0) || a.liveIdx - b.liveIdx;
  const unknownResult = (u, anchor) => {
    const r = base(u);
    r.why = agent
      ? u.newer
        ? `not in the catalog; a newer ${u.v} of the ${anchor?.catalogName || u.fam.sample} family, ranked directly above it`
        : u.fam
          ? `not in the catalog; same family as ${anchor?.catalogName || u.fam.sample}`
          : "not in the catalog"
      : `agent "${agentId}" is not in the catalog`;
    r.why += freeSuffix(u.free);
    return r;
  };

  const pos = new Map();
  results.forEach((r, i) => {
    if (!r._fk) return;
    const p = pos.get(r._fk) || { first: i, last: i };
    p.last = i;
    pos.set(r._fk, p);
  });
  const inserts = new Map();
  const addInsert = (idx, arr) => {
    if (!inserts.has(idx)) inserts.set(idx, []);
    inserts.get(idx).push(...arr);
  };
  for (const [fk, list] of byFam) {
    const p = pos.get(fk);
    if (!p) { noFam.push(...list); continue; }
    const news = list.filter((u) => u.newer).sort(verDesc).map((u) => unknownResult(u, results[p.first]));
    const olds = list.filter((u) => !u.newer).sort(verDesc).map((u) => unknownResult(u, results[p.last]));
    if (news.length) addInsert(p.first, news);
    if (olds.length) addInsert(p.last + 1, olds);
  }
  noFam.sort((a, b) => a.liveIdx - b.liveIdx).forEach((u) => addInsert(results.length, [unknownResult(u, null)]));

  const out = [];
  for (let i = 0; i <= results.length; i++) {
    for (const r of inserts.get(i) || []) out.push(r);
    if (i < results.length) {
      const { _fk, ...pub } = results[i];
      out.push(pub);
    }
  }
  return out;
}

// `agy models` output: a "Fetching available models..." header then one "id<TAB>name" per
// line (e.g. "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)"). Anything else is ignored.
export function parseAgyModels(text) {
  const out = [], seen = new Set();
  for (const line of String(text || "").split("\n")) {
    const p = line.replace(/\r$/, "").split("\t");
    if (p.length < 2) continue;
    const id = p[0].trim(), name = p.slice(1).join("\t").trim();
    if (!/^[a-z0-9][\w.-]*$/i.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}
