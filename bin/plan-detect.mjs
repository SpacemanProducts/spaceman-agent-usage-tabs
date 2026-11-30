// Plan detection: turns what each agent's own login/config already reports
// into an exact plan id from model-catalog.json (agents.<id>.plans[]).
// Pure functions only — callers inject the raw signals they read, the
// catalog, picks from settings and `now`. Nothing here guesses: no signal
// means plan null and a plain "unknown" reason, and a tier the agent can't
// tell apart (e.g. Antigravity Ultra 5x vs 20x) stays unknown with both
// candidates listed for the owner to pick.
//
// Signals accepted per agent (all optional; extra/unknown keys ignored):
//   claude       { subscriptionType, rateLimitTier, windows, limits, usage, plan }
//   codex        { idToken | id_token | tokens.id_token | auth.tokens.id_token,
//                  plan } — the ChatGPT plan comes from the id_token JWT claim
//                  "https://api.openai.com/auth".chatgpt_plan_type (payload only,
//                  the token itself is never logged or returned)
//   grok         { subscriptionTierDisplay | subscription_tier_display |
//                  settings.subscription_tier_display | payload.settings... }
//   antigravity  { tier | paidTier | currentTier ({id,name}), pools |
//                  quotaGroups ({displayName,buckets:[{window}]}), plan }
//   copilot      { copilotPlan | copilot_plan | accessTypeSku | access_type_sku |
//                  payload.{...}, plan }
// `plan`/`planName`/`tier` strings (e.g. the display plan a collector script
// already prints) are accepted for every agent as an extra report.
// `windows`/`limits`/`pools` only feed the result's `windows` list; pool and
// bucket names are never matched against plan names.

const DAY_MS = 24 * 60 * 60 * 1000;

// Who is talking, for the plain-English `why`. Only used in sentences.
const LABEL = { claude: "Claude", codex: "OpenAI", grok: "xAI", antigravity: "Google", copilot: "GitHub" };
const labelOf = (agentId) => LABEL[agentId] || String(agentId || "?");

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");
const uniq = (a) => [...new Set(a.filter(Boolean))];

function safeJson(text) {
  try { const j = JSON.parse(text); return j && typeof j === "object" ? j : null; } catch { return null; }
}

// Decode a JWT's payload segment. Returns the claims object or null; never
// throws and never exposes the token.
export function parseJwtPayload(token) {
  try {
    const t = String(token || "").trim().replace(/^bearer\s+/i, "");
    const parts = t.split(".");
    if (parts.length < 2 || !parts[1]) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4;
    const obj = JSON.parse(Buffer.from(b64 + "=".repeat(pad ? 4 - pad : 0), "base64").toString("utf8"));
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
  } catch { return null; }
}

// First non-empty string among the given candidates.
const firstStr = (...vals) => { for (const v of vals) { const s = str(v); if (s) return s; } return ""; };

// Antigravity's tier, mirroring bin/agy.mjs tierOf: paidTier/currentTier
// {id,name} first ("ultra"/"pro"/"free" inside id or name wins, else the raw
// name/id), then an already-normalized tier string.
function agyTier(tierStr, paidTier, currentTier) {
  for (const x of [paidTier, currentTier]) {
    if (!x || typeof x !== "object") continue;
    const id = str(x.id).toLowerCase(), name = str(x.name);
    for (const w of ["ultra", "pro", "free"])
      if (id.includes(w) || name.toLowerCase().includes(w)) return w[0].toUpperCase() + w.slice(1);
    if (name || id) return name || str(x.id);
  }
  return str(tierStr);
}

// Everything the agent reported that could name a plan, as raw strings.
function reportsFor(agentId, s) {
  const out = [];
  const push = (v) => { const x = str(v); if (x) out.push(x); };
  const payload = typeof s?.payload === "string" ? safeJson(s.payload) : s?.payload;
  const src = payload && typeof payload === "object" ? payload : s;

  if (agentId === "claude") {
    push(firstStr(s?.subscriptionType, src.subscriptionType));
    push(firstStr(s?.rateLimitTier, src.rateLimitTier));
  } else if (agentId === "codex") {
    const token = firstStr(s?.idToken, s?.id_token, s?.tokens?.id_token, s?.auth?.tokens?.id_token,
      s?.auth?.id_token, src.tokens?.id_token, src.auth?.tokens?.id_token, src.id_token);
    const claims = token ? parseJwtPayload(token) : null;
    push(claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type);
  } else if (agentId === "grok") {
    push(firstStr(s?.subscriptionTierDisplay, s?.subscription_tier_display,
      src.settings?.subscription_tier_display, src.subscription_tier_display,
      src.subscriptionTierDisplay));
  } else if (agentId === "antigravity") {
    push(agyTier(firstStr(s?.tier, s?.planTier, src.tier),
      s?.paidTier ?? src.paidTier, s?.currentTier ?? src.currentTier));
  } else if (agentId === "copilot") {
    const plan = firstStr(s?.copilotPlan, s?.copilot_plan, src.copilot_plan, src.copilotPlan);
    const sku = firstStr(s?.accessTypeSku, s?.access_type_sku, src.access_type_sku, src.accessTypeSku);
    push(plan); push(sku);
    // "individual" is GitHub's name for the paid individual plan and a free
    // account still says copilot_plan "individual"; the sku is what tells
    // them apart (same rule as bin/copilot.mjs planOf). Report "free" too.
    if (/free/i.test(sku) || /free/i.test(plan)) push("free");
  }
  // A display plan string any caller already has (collector output, builtin
  // tierLabel, ...) is always a valid extra report.
  push(firstStr(s?.plan, s?.planName));
  push(firstStr(s?.tier));
  return uniq(out);
}

// Normalize one window label into the catalog vocabulary where possible.
function windowName(w) {
  const s = String(w || "").toLowerCase().trim();
  if (!s) return "";
  if (/session|5\s*h|five|hour/.test(s)) return "5h";
  if (/week|seven_?day/.test(s)) return "weekly";
  if (/month|billing/.test(s)) return "monthly";
  return s;
}

function addWindow(list, w) {
  if (w == null) return;
  const raw = typeof w === "object" ? (w.window ?? w.name ?? w.title ?? "") : w;
  const n = windowName(raw);
  if (n && !list.includes(n)) list.push(n);
}

// Windows the agent actually reported: explicit lists, Claude's usage-payload
// keys (five_hour/seven_day) and limits[].kind, Antigravity quota-pool bucket
// windows. Never invented.
function windowsOf(s) {
  const out = [];
  const usage = [s?.usage, typeof s?.payload === "string" ? safeJson(s.payload) : s?.payload]
    .find((u) => u && typeof u === "object");
  for (const w of [].concat(s?.windows || [])) addWindow(out, w);
  for (const l of [].concat(s?.limits || [])) if (l && typeof l === "object") addWindow(out, l.window ?? l.name ?? l.title);
  if (usage) {
    if (usage.five_hour) addWindow(out, "5h");
    if (usage.seven_day) addWindow(out, "weekly");
    for (const l of [].concat(usage.limits || [])) if (l && typeof l === "object") addWindow(out, l.kind ?? l.window);
    for (const w of [].concat(usage.windows || [])) addWindow(out, w);
  }
  const groups = [].concat(s?.pools || s?.quotaGroups || s?.quota?.groups || []);
  for (const g of groups) for (const b of [].concat(g?.buckets || [])) if (b && typeof b === "object") addWindow(out, b.window ?? b.windowId ?? b.name);
  return out;
}

const normKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

// needle occurs in hay with non-alphanumeric (or string-edge) boundaries on
// both sides — so "pro" hits "Claude Pro" and "copilot pro+", "pro+" hits only
// "Pro+", and "free_limited_copilot" hits nothing.
function boundedIncludes(hay, needle) {
  let i = hay.indexOf(needle);
  while (i !== -1) {
    const before = i === 0 || !/[a-z0-9]/.test(hay[i - 1]);
    const after = i + needle.length >= hay.length || !/[a-z0-9]/.test(hay[i + needle.length]);
    if (before && after) return true;
    i = hay.indexOf(needle, i + 1);
  }
  return false;
}

// The ways one reported string can name a plan: the string itself, plus —
// for underscore-joined values like rateLimitTier "default_claude_pro" or
// sku "individual_pro" — each meaningful token. Tokens equal to the agent's
// own name ("claude", "copilot", ...) are skipped: they appear in every
// plan id and would make everything a candidate.
function needlesFor(report, agentId) {
  const out = [String(report || "").toLowerCase().trim()];
  if (String(report).includes("_"))
    for (const t of String(report).toLowerCase().split("_")) {
      const x = t.trim();
      if (x.length >= 3 && normKey(x) !== normKey(agentId) && normKey(x) !== normKey(labelOf(agentId))) out.push(x);
    }
  return uniq(out.filter(Boolean));
}

// Plans one report names. Exact wins: a report equal to a plan's id or name
// (case-insensitive) picks only those — "SuperGrok" is NOT "SuperGrok Heavy",
// "pro" is NOT "Pro+". Only when nothing is exact does bounded substring
// matching run, which is where honest ambiguity ("max" -> Max 5x or 20x)
// comes from.
function plansForReport(report, planList, agentId) {
  const full = String(report || "").toLowerCase().trim();
  const exact = planList.filter((p) => String(p.id || "").toLowerCase().trim() === full || String(p.name || "").toLowerCase().trim() === full);
  if (exact.length) return exact;
  const needles = needlesFor(report, agentId);
  return planList.filter((p) => {
    const hay = `${p.id || ""} ${p.name || ""}`.toLowerCase();
    return needles.some((n) => boundedIncludes(hay, n));
  });
}

const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return a.slice(0, i); };

// "Ultra 5x"/"Ultra 20x" -> "5x"/"20x": strip the shared prefix so the choice
// reads as the distinguishing part only.
// Plans sharing one name (Codex "Pro" at $100/$200/$500) are told apart by
// their price, else their id, so the choice never reads as blanks.
function shortNames(plans) {
  const base = plans.map((p) => str(p.name) || str(p.id));
  const names = base.map((n, i) => {
    if (base.filter((x) => x.toLowerCase() === n.toLowerCase()).length < 2) return n;
    const price = Number(plans[i].priceUsdMonth);
    return Number.isFinite(price) && price > 0 ? `${n} $${price}` : `${n} (${plans[i].id})`;
  });
  if (!names.length) return [];
  let pre = names[0];
  for (const n of names.slice(1)) pre = commonPrefix(pre, n);
  if (!/\s$/.test(pre)) pre = pre.slice(0, pre.lastIndexOf(" ") + 1); // cut at a word boundary
  return names.map((n) => (pre.length > 1 && n.toLowerCase().startsWith(pre.toLowerCase()) ? n.slice(pre.length).trim() : n));
}

const joinOr = (list) => (list.length <= 1 ? list.join("") : list.length === 2 ? `${list[0]} or ${list[1]}` : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`);

// detectPlan(agentId, signals, catalog) ->
//   { agent, plan: planId|null, name, known, candidates:[planIds], why, windows }
// plus `planNames`/`planWindows` maps applyPick uses to name a saved pick.
// catalog is the parsed model-catalog.json ({ agents: { <id>: { plans: [...] } } }).
export function detectPlan(agentId, signals, catalog) {
  const id = String(agentId || "");
  const s = signals && typeof signals === "object" ? signals : {};
  const windows = windowsOf(s);
  const reports = reportsFor(id, s);
  const seen = reports.join(", ");
  const plans = catalog?.agents?.[id]?.plans;
  const planList = Array.isArray(plans) ? plans.filter((p) => p && typeof p === "object" && str(p.id)) : [];
  const planNames = {}, planWindows = {}, indexOf = {};
  planList.forEach((p, i) => { planNames[p.id] = str(p.name) || p.id; planWindows[p.id] = Array.isArray(p.windows) ? p.windows : []; indexOf[p.id] = i; });
  const base = { agent: id, plan: null, name: "", known: false, candidates: [], why: "", windows, planNames, planWindows };

  if (!reports.length) return { ...base, why: `unknown: ${id} reported no plan` };
  if (!planList.length) return { ...base, why: `${labelOf(id)} reports ${seen}, which the plan catalog doesn't cover.` };

  const hitIds = new Set();
  for (const r of reports) for (const p of plansForReport(r, planList, id)) hitIds.add(p.id);
  const matched = planList.filter((p) => hitIds.has(p.id));
  // A plan's ambiguousWith siblings can't be told apart from it either, so
  // they join the candidate set even though no report named them directly.
  const have = new Set(matched.map((p) => p.id));
  for (const p of [...matched])
    for (const a of Array.isArray(p.ambiguousWith) ? p.ambiguousWith : [])
      if (!have.has(a) && planList.some((q) => q.id === a)) { have.add(a); matched.push(planList.find((q) => q.id === a)); }
  matched.sort((a, b) => indexOf[a.id] - indexOf[b.id]);
  const candidates = matched.map((p) => p.id);

  if (!matched.length)
    return { ...base, why: `${labelOf(id)} reports ${seen}, which matches no plan in the catalog.` };
  if (matched.length === 1) {
    const p = matched[0];
    return { ...base, plan: p.id, name: planNames[p.id], known: true, candidates, why: `${labelOf(id)} reports ${seen}; that is ${planNames[p.id]}.` };
  }
  const shorts = shortNames(matched);
  return { ...base, candidates, why: `${labelOf(id)} reports ${seen} but not whether it is ${joinOr(shorts)}; pick yours.` };
}

// applyPick(detected, picks) — picks is { <agent>: { plan, at } } from
// settings. A saved pick wins only while it is still one of the candidates,
// or when detection found nothing at all (plan null, no candidates). When
// detection is certain or the pick no longer matches, detection stands.
// The result is the detectPlan shape plus `pickedByYou`.
export function applyPick(detected, picks) {
  const d = detected && typeof detected === "object" ? detected : {};
  const out = { ...d, pickedByYou: false };
  const raw = picks?.[d.agent];
  const pickPlan = str(typeof raw === "string" ? raw : raw?.plan);
  if (!pickPlan) return out;

  const cands = Array.isArray(d.candidates) ? d.candidates.filter(Boolean) : [];
  const wins = !d.plan && !cands.length ? true            // nothing detected: the pick is all we have
    : cands.length ? cands.includes(pickPlan)              // still one of the candidates
    : d.plan === pickPlan;                                 // certain detection agrees
  if (!wins) return out;

  const names = d.planNames && typeof d.planNames === "object" ? d.planNames : {};
  const wins_ = { ...out, plan: pickPlan, name: names[pickPlan] || pickPlan, pickedByYou: true };
  if (d.planWindows && Array.isArray(d.planWindows[pickPlan]) && d.planWindows[pickPlan].length && pickPlan !== d.plan)
    wins_.windows = d.planWindows[pickPlan];
  wins_.why = `${str(d.why).replace(/[.\s]+$/, "")}; picked by you.`;
  return wins_;
}

// Daily re-check: true once the last check is more than 24 h old (or never
// happened / is unusable). On-demand rechecks are the caller's button.
export function needsRecheck(lastAt, now = Date.now()) {
  const t = Number(lastAt);
  if (!Number.isFinite(t) || t <= 0) return true;
  const n = Number(now);
  if (!Number.isFinite(n)) return true;
  return n - t > DAY_MS;
}
