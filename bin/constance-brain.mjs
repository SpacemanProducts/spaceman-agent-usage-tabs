// Which CLI runs Constance's own planning brain. Default is Claude Code (`claude`); the owner
// can point her at another agent's CLI with settings.constanceBrain. antigravity's login lives
// in the desktop keyring, so it is allowed only when the owner already opted that agent in via
// constanceKeyringAgents; grok, codex and copilot run her steps outside the sandbox, so they
// need the per-agent opt-in constanceBrainUnsandboxed (copilot needs the keyring opt-in too).
// Everything here is pure except brainCommand's one read of the collector's cached
// live-models.json: the caller reads settings and data.json and passes them in. agy,
// grok, codex and copilot have no system-prompt flag, so their runs are always fresh-shaped and
// the role rides inside the prompt; their walls are read off the report text plus the agent's
// own limit bars, not Claude's "hit your limit" exit.
import fs from "node:fs";
import path from "node:path";
import { limitWall } from "./constance-wall.mjs";
import { loadCatalog, rankModels } from "./model-catalog.mjs";
import { EFFORTS, DEFAULT_TIMEOUT_SEC, checkModel } from "./agy-headless.mjs";
import { stateDir } from "./constance-jobs.mjs";

export const BRAINS = {
  claude: { id: "claude", name: "Claude Code", cli: "claude" },
  antigravity: { id: "antigravity", name: "Antigravity", cli: "agy" },
  grok: { id: "grok", name: "Grok", cli: "grok" },
  codex: { id: "codex", name: "Codex", cli: "codex" },
  copilot: { id: "copilot", name: "Copilot", cli: "copilot" },
};

// What each non-Claude brain needs before she may run on it, checked in order. `list` names
// the settings.json array the agent id must appear in: constanceKeyringAgents for an agent
// whose login lives in the desktop keyring (the same opt-in sandboxed workers need), and
// constanceBrainUnsandboxed for an agent whose brain steps would run on the host, outside
// bubblewrap. claude needs nothing (it is her own paid plan) and antigravity only the keyring.
const BRAIN_NEEDS = {
  antigravity: [
    { list: "constanceKeyringAgents", why: 'Antigravity keeps its login in the desktop keyring; add "antigravity" to constanceKeyringAgents in settings to let her brain use it. She stays on Claude Code until then.' },
  ],
  grok: [
    { list: "constanceBrainUnsandboxed", why: 'Grok would run her brain steps outside the sandbox; add "grok" to constanceBrainUnsandboxed in settings to let her brain use it. She stays on Claude Code until then.' },
  ],
  codex: [
    { list: "constanceBrainUnsandboxed", why: 'Codex would run her brain steps outside the sandbox; add "codex" to constanceBrainUnsandboxed in settings to let her brain use it. She stays on Claude Code until then.' },
  ],
  copilot: [
    { list: "constanceKeyringAgents", why: 'Copilot keeps its login in the desktop keyring; add "copilot" to constanceKeyringAgents in settings to let her brain use it. She stays on Claude Code until then.' },
    { list: "constanceBrainUnsandboxed", why: 'Copilot would run her brain steps outside the sandbox; add "copilot" to constanceBrainUnsandboxed in settings to let her brain use it. She stays on Claude Code until then.' },
  ],
};

export function pickBrain(settings = {}) {
  const raw = settings?.constanceBrain;
  // Only a known brain id is honored; anything else (missing, unknown, wrong case) is Claude.
  const wanted = Object.hasOwn(BRAINS, raw) ? raw : "claude";
  if (wanted === "claude") return { ...BRAINS.claude, wanted, ok: true, why: "" };
  for (const need of BRAIN_NEEDS[wanted] || []) {
    const list = settings?.[need.list];
    if (!(Array.isArray(list) && list.includes(wanted)))
      return { ...BRAINS.claude, wanted, ok: false, why: need.why };
  }
  return { ...BRAINS[wanted], wanted, ok: true, why: "" };
}

// agy model preference, best first, kept for old importers: the catalog's antigravity
// preference lists flattened (lead, then hard, then routine, no duplicates), [] when the
// catalog can't load. A live model agy no longer lists (state "unavailable") never wins,
// no matter where it sits.
const AGY_CATALOG = loadCatalog();
const AGY_AGENT = AGY_CATALOG?.agents?.antigravity;
export const AGY_RANK = AGY_CATALOG?.error || !AGY_AGENT
  ? []
  : [...new Set(["lead", "hard", "routine"].flatMap((role) =>
      (Array.isArray(AGY_AGENT.preference?.[role]) ? AGY_AGENT.preference[role] : [])
        .filter((m) => typeof m === "string")))];

// Brains with no curated rank list: the model comes straight from the agent's own live
// models in data.json — the owner's constanceBrainModel override first, then a model the
// list flags as its default/recommended/top pick, else the first usable one listed.
const LIVE_LIST_BRAINS = new Set(["grok", "codex", "copilot"]);
const isFlagged = (m) => !!(m.default || m.recommended || m.top);

const usable = (m) => m && typeof m === "object" && m.state !== "unavailable";
const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

export function topModel(agent, settings = {}) {
  const models = Array.isArray(agent?.models) ? agent.models.filter(usable) : [];
  if (!models.length) return null;
  const want = settings?.constanceBrainModel;
  if (want) {
    const hit = models.find((m) => same(m.id, want) || same(m.name, want));
    if (hit) return { id: hit.id, name: hit.name };
  }
  if (LIVE_LIST_BRAINS.has(agent?.id)) {
    const pick = models.find(isFlagged) || models[0];
    return { id: pick.id, name: pick.name };
  }
  // Antigravity ranks against the model catalog: the live list wins, vanished models drop
  // out, and newer unknown family versions rank above their catalog family. On a catalog
  // error or an empty ranking the AGY_RANK loop / first-usable fallback below still applies.
  if (agent?.id === "antigravity" && !AGY_CATALOG?.error) {
    const ranked = rankModels("antigravity", models, AGY_CATALOG, { role: "lead" });
    if (ranked.length) {
      const pick = ranked[0];
      return { id: pick.id, name: pick.name };
    }
  }
  for (const rank of AGY_RANK) {
    const hit = models.find((m) => same(m.name, rank));
    if (hit) return { id: hit.id, name: hit.name };
  }
  const first = models[0];
  return { id: first.id, name: first.name };
}

// Which antigravity quota pool a model draws from: Claude and GPT models share one pool,
// everything else is Gemini.
export function poolOf(modelName) {
  return /^(claude|gpt)/i.test(String(modelName || "").trim()) ? "Claude/GPT" : "Gemini";
}

const findAgent = (data, id) => (Array.isArray(data?.agents) ? data.agents : []).find((a) => a && a.id === id);

// The { id, limits, unsure } object pace() reads. For antigravity the bars arrive titled
// "<pool> Session" / "<pool> Weekly"; she only sees the pool her chosen model burns, renamed
// to plain "Session" / "Weekly" so the pacing windows line up with Claude's. The other
// brains pass their own agent entry through like Claude does.
export function brainLimits(data, brain, model) {
  const id = typeof brain === "string" ? brain : brain?.id;
  if (id === "antigravity") {
    const entry = findAgent(data, "antigravity");
    if (!entry) return { id: "antigravity", limits: [], unsure: true };
    const pool = model?.name ? poolOf(model.name) : "Gemini";
    const limits = (Array.isArray(entry.limits) ? entry.limits : []).flatMap((l) => {
      const title = String(l?.title || "");
      const suffix = title === `${pool} Session` ? "Session" : title === `${pool} Weekly` ? "Weekly" : null;
      return suffix ? [{ ...l, title: suffix }] : [];
    });
    return { id: "antigravity", limits, unsure: entry.unsure };
  }
  const own = Object.hasOwn(BRAINS, id) ? id : "claude";
  const entry = findAgent(data, own);
  return entry || { id: own, limits: [], unsure: true };
}

// agy's live model list rebuilt from the collector's cached live-models.json — the same
// "id<TAB>name" text checkModel parses (constance-handouts.mjs agyModelsText reads the same
// file). "" when nothing usable is cached: an empty list can never vouch for a model, so
// --model then passes through as given.
function agyModelsText() {
  try {
    const ms = JSON.parse(fs.readFileSync(path.join(path.dirname(stateDir()), "live-models.json"), "utf8"))?.antigravity?.models;
    if (!Array.isArray(ms)) return "";
    return ms.filter((m) => m && m.id).map((m) => `${m.id}\t${m.name || m.id}`).join("\n");
  } catch { return ""; }
}

// The argv for one run of her brain. claude gets the role as a system prompt and can resume a
// session; the other brains have no system-prompt flag, so the role is folded into the prompt
// (agy always starts fresh; grok/copilot resume with -r, codex with `exec resume`). agy also
// gets --print-timeout (default 1800s; agy's 0s "wait forever" is never emitted — a brain step
// must not hang) and --effort high by default, because she is the lead and plans and reviews;
// an `effort` option, a `constanceBrainEffort` option, or settings.constanceBrainEffort that is
// a known EFFORTS level (case-insensitive) wins, while a set-but-invalid value omits the flag
// entirely. A given --model is checked against agy's cached live list (live-models.json, parsed
// by checkModel from "id<TAB>name" lines): a listed model launches as its id, an unlisted one is
// dropped — agy then runs its default instead of exiting 1 — and the return carries modelDropped
// with the reason; with no cached list --model passes through unchecked. `jsonSchema` is an
// antigravity-only option (the same shape buildArgs takes): it adds --json-schema with the value
// stringified unless it already is a string; every other brain ignores it.
export function brainCommand({ brain, model, role, prompt, session, resume, effort, constanceBrainEffort, timeoutSec, jsonSchema, settings } = {}) {
  const id = typeof brain === "string" ? brain : brain?.id;
  const text = `${role}\n\n${prompt}`;
  if (id === "antigravity") {
    const sec = Number(timeoutSec);
    const timeout = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : DEFAULT_TIMEOUT_SEC;
    const wantEffort = effort ?? constanceBrainEffort ?? settings?.constanceBrainEffort;
    const noEffort = wantEffort == null || wantEffort === "";
    const e = noEffort ? "high" : String(wantEffort).toLowerCase();
    let modelArg = model ? String(model) : "";
    let modelDropped = "";
    if (modelArg) {
      const live = agyModelsText();
      if (live) {
        const chk = checkModel(modelArg, live);
        if (chk.ok) modelArg = chk.id;
        else { modelArg = ""; modelDropped = chk.why; }
      }
    }
    return {
      cmd: "agy",
      args: ["--dangerously-skip-permissions", "--output-format", "json",
        "--print-timeout", `${timeout}s`,
        ...(noEffort || EFFORTS.includes(e) ? ["--effort", e] : []),
        ...(modelArg ? ["--model", modelArg] : []),
        ...(jsonSchema != null && jsonSchema !== "" ? ["--json-schema", typeof jsonSchema === "string" ? jsonSchema : JSON.stringify(jsonSchema)] : []),
        "-p", text],
      ...(modelDropped ? { modelDropped } : {}),
    };
  }
  if (id === "grok") {
    return {
      cmd: "grok",
      args: ["--permission-mode", "bypassPermissions", "--output-format", "json",
        ...(model ? ["-m", model] : []),
        ...(resume && session ? ["-r", session] : []), "-p", text],
    };
  }
  if (id === "codex") {
    return {
      cmd: "codex",
      args: resume && session
        ? ["exec", "resume", session, text]
        : ["exec", "--dangerously-bypass-approvals-and-sandbox", "--json",
           ...(model ? ["-m", model] : []), text],
    };
  }
  if (id === "copilot") {
    return {
      cmd: "copilot",
      args: ["--allow-tool=shell(node:*)", "--allow-tool=shell(git:*)", "--allow-tool=write",
        "--deny-tool=shell(git push)", "--deny-tool=shell(rm:*)", "--no-ask-user", "-s",
        ...(model ? ["--model", model] : []),
        ...(resume && session ? ["-r", session] : []), "-p", text],
    };
  }
  return {
    cmd: "claude",
    // Lean session: an empty MCP config plus --strict-mcp-config and
    // --disable-slash-commands keep her steps from paying the cache-creation
    // cost of every MCP tool list and skill on each step; --tools trims the
    // built-ins to what she uses.
    args: ["-p", "--model", model || "opus", "--dangerously-skip-permissions",
      "--output-format", "text",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands", "--tools", "Bash,Read,Edit,Write",
      "--append-system-prompt", role,
      ...(resume ? ["--resume", session] : ["--session-id", session]), prompt],
  };
}

const AGY_LIMIT = /quota|rate.?limit|resource.?exhausted|\b429\b|usage limit|limit reached/i;
// grok/codex/copilot don't share one wording: any report line naming a limit or a quota is a
// wall (Copilot's "You've hit the rate limit for this model." / "... session rate limit." /
// "... weekly rate limit." all land here).
const REPORT_LIMIT = /\b(?:limits?|quota)\b|resource.?exhausted|\b429\b/i;
const WALL_REPORT = { antigravity: AGY_LIMIT, grok: REPORT_LIMIT, codex: REPORT_LIMIT, copilot: REPORT_LIMIT };
const AGY_FALLBACK_MS = 60 * 60e3;
const resetsMs = (l, now) => {
  const t = new Date(l?.resetsAt || "").getTime();
  return Number.isFinite(t) && t > now ? t : null;
};

// null when the run didn't hit a wall; else { until, stated, text } like limitWall. For the
// report-scanning brains the report text is the only signal, and the wait comes from the
// agent's limit bars: the latest reset among the nearly-spent ones (percent >= 0.85), else the
// earliest future reset, else an hour.
export function brainWall(brain, report, now = Date.now(), limits = []) {
  const id = typeof brain === "string" ? brain : brain?.id;
  const re = Object.hasOwn(WALL_REPORT, id) ? WALL_REPORT[id] : null;
  if (!re) return limitWall(report, now);
  const lines = String(report || "").split("\n");
  const hit = lines.find((l) => re.test(l));
  if (hit === undefined) return null;
  const list = Array.isArray(limits) ? limits : [];
  const hot = list.filter((l) => (Number(l?.percent) || 0) >= 0.85).map((l) => resetsMs(l, now)).filter((t) => t !== null);
  const all = list.map((l) => resetsMs(l, now)).filter((t) => t !== null);
  let until = null;
  if (hot.length) until = Math.max(...hot);
  else if (all.length) until = Math.min(...all);
  return { until: until ?? now + AGY_FALLBACK_MS, stated: until !== null, text: hit.trim().slice(0, 200) };
}

export function milkLabel(brainId) {
  return "Lead Chef intensity";
}
