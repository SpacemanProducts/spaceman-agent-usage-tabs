// Constance first-run card: on a new machine she asks once, before the first
// real job, for the brain, per-agent plan and sandbox choices — all on one
// card. Everything here is pure: settings, the collector's data.json record
// and the model catalog are injected, nothing is read from disk and nothing
// throws on null or garbage input.
//
//   firstRunCard({ settings, data, catalog }) -> {
//     needed,                                   // false once constanceFirstRunDone is set
//     brain:   { pick, why, needsConfirm },     // constance-leadpick.defaultBrain
//     plans:   [{ agent, plan, known, why }],   // one row per detected agent, never a guess
//     sandbox: { level, why },                  // constance-levels.resolveLevel, "strict" by default
//     missing: [...],                           // lead agents with no data.json record at all
//   }
//
//   mayLaunchReal(settings) -> { ok, why }
//     A real (non-practice) job may only launch after the owner confirmed the
//     first-run card (constanceFirstRunDone === true) or while practice mode is
//     on (constancePractice === true — nothing real ever launches there anyway).
import { defaultBrain } from "./constance-leadpick.mjs";
import { resolveLevel } from "./constance-levels.mjs";

const LEAD_AGENTS = ["claude", "codex", "grok", "antigravity", "copilot"];
const UNKNOWN_PLAN = "unknown: no plan reported";

const agentsOf = (data) => (Array.isArray(data?.agents) ? data.agents : []);
const agentOf = (data, id) => agentsOf(data).find((a) => a && typeof a === "object" && a.id === id) || null;

// The detected-plan list defaultBrain() expects, built exactly like
// brainNow() in constance-ctx.mjs: signedIn means the agent is present and
// neither signedIn nor installed was reported false; the plan id is priced
// through catalog.agents.<id>.plans (priceUsdMonth, else 0).
function detectedPlans(data, catalog) {
  return LEAD_AGENTS.map((id) => {
    const a = agentOf(data, id);
    const planId = a?.planDetect?.plan;
    const plans = catalog?.agents?.[id]?.plans;
    const entry = planId && Array.isArray(plans)
      ? plans.find((p) => p && (p.id === planId || p.name === planId))
      : null;
    return {
      agent: id,
      signedIn: !!a && a.signedIn !== false && a.installed !== false,
      plan: planId
        ? { id: planId, priceUsdMonth: Number.isFinite(entry?.priceUsdMonth) ? entry.priceUsdMonth : 0 }
        : null,
    };
  });
}

// One honest row per lead agent data.json actually carries. A plan is only
// ever what planDetect reported — absent or unreadable means null and an
// "unknown" why, never a guess.
function planRows(data) {
  const rows = [];
  for (const a of agentsOf(data)) {
    if (!a || typeof a !== "object" || !LEAD_AGENTS.includes(a.id)) continue;
    const pd = a.planDetect && typeof a.planDetect === "object" ? a.planDetect : null;
    const why = typeof pd?.why === "string" && pd.why ? pd.why : UNKNOWN_PLAN;
    rows.push({
      agent: a.id,
      plan: pd && pd.plan != null ? pd.plan : null,
      known: pd?.known === true,
      why,
    });
  }
  return rows;
}

// The default sandbox level a fresh job would get: resolveLevel with the
// wildcard agent and project, so only global entries (agent "*", project "*")
// can raise it above strict — the same fallback every launch path takes.
function defaultSandbox(settings) {
  try {
    const r = resolveLevel(settings, "*", "*", Date.now(), { home: "", project: "*" });
    return { level: r?.level === "extended" || r?.level === "host" ? r.level : "strict", why: r?.why || "no sandbox level set; the standard sandbox applies" };
  } catch {
    return { level: "strict", why: "sandbox level unreadable; the standard sandbox applies" };
  }
}

export function firstRunCard(arg) {
  const { settings, data, catalog } = arg && typeof arg === "object" ? arg : {};
  const s = settings && typeof settings === "object" ? settings : {};
  const d = data && typeof data === "object" ? data : {};
  const c = catalog && typeof catalog === "object" ? catalog : {};
  const detected = detectedPlans(d, c);
  const pick = defaultBrain(s, detected);
  const present = new Set(agentsOf(d).filter((a) => a && typeof a === "object").map((a) => a.id));
  return {
    needed: s.constanceFirstRunDone !== true,
    brain: { pick: pick.brain, why: pick.why, needsConfirm: pick.needsConfirm === true },
    plans: planRows(d),
    sandbox: defaultSandbox(s),
    missing: LEAD_AGENTS.filter((id) => !present.has(id)),
  };
}

export function mayLaunchReal(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  if (s.constanceFirstRunDone === true) {
    return { ok: true, why: "the first-run card was already confirmed" };
  }
  if (s.constancePractice === true) {
    return { ok: true, why: "practice mode is on, so no real job launches anyway" };
  }
  return { ok: false, why: "First run: confirm brain, plan and sandbox on the setup card first." };
}
