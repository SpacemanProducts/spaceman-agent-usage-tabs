// Devin model pick: which `--model` Constance may pass to `devin`.
//
// Devin's free models are a moving target, so the facts live in data
// (model-catalog.json -> agents.devin.freeWindows: [{model, until, note}]),
// never in code. pickDevinModel() is pure: the caller injects the catalog,
// the parsed `devin models` listing, `now` and settings, so tests need no
// real CLI, home folder or network.
//
// Rules:
//   - a free window is open while now < until (until is the exclusive end);
//   - the window's catalog `model` (a family name like "SWE-2 Flash" or a
//     full id like "swe-2-flash-medium") must match a model the installed
//     CLI actually lists — an unconfirmed id is never passed to `--model`;
//   - when several windows are open, the one ending latest wins;
//   - when every window has closed Devin is off (model null) unless
//     settings.constanceDevinPlanQuota === true AND limitsReadable === true,
//     in which case Devin runs with no --model (its own default), free:false —
//     that spends the owner's paid plan quota, so it is opt-in only;
//   - a missing constanceDevinPlanQuota setting means off.
//
// pickDevinModelProbed() wraps pickDevinModel: when the pick would switch
// Devin to a model different from the one it last used successfully, it asks
// chooseModel (bin/constance-modelprobe.mjs) to prove the new model answers
// first. The probe is injectable (`probe`, default a real `devin` run through
// probeModel); on failure the working model is kept and a plain `reason`
// string is returned for the caller to show. Existing callers of the pure,
// synchronous pickDevinModel() are untouched.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeModel, chooseModel } from "./constance-modelprobe.mjs";
import { launchCommand } from "./constance-agents.mjs";
import { sandboxLaunch } from "./constance-sandbox.mjs";

// Parse `devin models` text (the default human-readable listing) into
// [{ id, name, family, note }]. Family headers look like `SWE-2 Flash
// (swe-2-flash)`; model rows are indented `swe-2-flash-medium   SWE-2 Flash
// Medium  [262K context, Free]`. `aliases:` lines and the "Available models"
// banner are skipped. JSON output (`devin models list --format json`) is
// accepted too. Anything unrecognized yields an empty list — never a guess.
export function parseDevinModels(text) {
  if (text && typeof text === "object") return modelsFromJson(text);
  const src = String(text ?? "");
  const t = src.trim();
  if (t.startsWith("{")) {
    try { return modelsFromJson(JSON.parse(t)); } catch { /* fall through to text */ }
  }
  const out = [];
  let family = "";
  for (const line of src.split("\n")) {
    if (!line.trim() || /^\s*aliases?:/i.test(line)) continue;
    const head = line.match(/^([A-Za-z][^()\n]*?)\s*\(([^()\s][^()]*)\)\s*$/);
    if (head && !/^\s/.test(line)) {
      if (/^available models/i.test(head[1].trim())) continue;
      family = head[2].trim();
      continue;
    }
    const row = line.match(/^\s+([A-Za-z0-9][A-Za-z0-9._-]*)\s{2,}(.+?)\s*$/);
    if (!row) continue;
    const id = row[1];
    if (/^aliases?:/i.test(id)) continue;
    const rest = row[2].match(/^(.+?)\s{2,}(\[.*\])?\s*$/);
    const name = (rest ? rest[1] : row[2]).trim();
    const note = rest && rest[2] ? rest[2].replace(/^\[|\]$/g, "").trim() : "";
    out.push({ id, name, family, note });
  }
  return out;
}

function modelsFromJson(doc) {
  const fams = Array.isArray(doc?.families) ? doc.families : [];
  const out = [];
  for (const f of fams) {
    if (!f || typeof f !== "object") continue;
    const family = String(f.slug || f.family_uid || f.family_label || "");
    for (const v of Array.isArray(f.variants) ? f.variants : []) {
      if (!v || typeof v !== "object" || !v.model_uid) continue;
      out.push({
        id: String(v.model_uid),
        name: String(v.label || v.model_uid),
        family,
        note: [v.cost_summary, v.description].filter(Boolean).join(" "),
      });
    }
  }
  return out;
}

// Lowercase alphanumerics only, so "SWE-2.1", "swe-2-1" and "SWE 2 1" compare equal.
function norm(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// The catalog may arrive as the whole model-catalog.json, as agents.devin,
// or already as the freeWindows array itself.
function windowsOf(catalog) {
  const c = catalog && typeof catalog === "object" ? catalog : {};
  const list = Array.isArray(c.freeWindows) ? c.freeWindows
    : Array.isArray(c.devin?.freeWindows) ? c.devin.freeWindows
    : Array.isArray(c.agents?.devin?.freeWindows) ? c.agents.devin.freeWindows
    : [];
  return list
    .filter((w) => w && typeof w === "object" && w.model && w.until)
    .map((w) => ({ model: String(w.model), until: String(w.until), untilMs: Date.parse(w.until), note: String(w.note || "") }))
    .filter((w) => Number.isFinite(w.untilMs));
}

// Match a catalog model name/id to a model the installed CLI lists.
// Exact id or display-name match wins; otherwise the catalog name may be a
// family prefix ("SWE-2 Flash" covers swe-2-flash-*). Within a family prefer
// the variant the CLI marks Free, then "-medium" (the tier Constance pinned
// before), then the family's bare id, then listing order — deterministic.
function matchModel(catalogModel, live) {
  const n = norm(catalogModel);
  if (!n || !live.length) return null;
  const exact = live.find((e) => norm(e.id) === n || norm(e.name) === n);
  if (exact) return exact.id;
  const group = live.filter((e) =>
    norm(e.id).startsWith(n) || norm(e.name).startsWith(n) || norm(e.family) === n);
  if (!group.length) return null;
  const rank = (e) =>
    (/\bfree\b/i.test(e.note || "") ? 4 : 0) +
    (/-medium$/.test(e.id) ? 2 : 0) +
    (norm(e.family) && norm(e.id) === norm(e.family) ? 1 : 0);
  let best = group[0], bestRank = rank(best);
  for (const e of group.slice(1)) {
    const r = rank(e);
    if (r > bestRank) { best = e; bestRank = r; }
  }
  return best.id;
}

function liveList(liveModels) {
  if (typeof liveModels === "string") return parseDevinModels(liveModels);
  if (Array.isArray(liveModels)) {
    if (liveModels.every((x) => typeof x === "string")) return parseDevinModels(liveModels.join("\n"));
    return liveModels.filter((e) => e && typeof e === "object" && e.id);
  }
  return [];
}

// -> { on: bool, model: id|null, free: bool, until, why }
// on:false = Devin is off. on:true with model null = run without --model
// (only after the free windows, on the owner's plan quota).
export function pickDevinModel({ catalog, liveModels, now = Date.now(), settings = {}, limitsReadable = false } = {}) {
  const s = settings && typeof settings === "object" ? settings : {};
  // Only the caller's own limit reading counts; a settings value can never
  // claim the limits are readable (that would open paid use).
  const readable = limitsReadable === true;
  const nowMs = typeof now === "string" ? Date.parse(now) : Number(now);
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  const live = liveList(liveModels);
  const windows = windowsOf(catalog);

  const openRaw = windows.filter((w) => w.untilMs > at);
  const open = openRaw
    .map((w) => ({ ...w, id: matchModel(w.model, live) }))
    .filter((w) => w.id);
  if (open.length) {
    const w = open.reduce((a, b) => (b.untilMs > a.untilMs ? b : a));
    const why = `free until ${w.until}${w.note ? ` — ${w.note}` : ""}`;
    return { on: true, model: w.id, free: true, until: w.until, why };
  }
  // A window still open whose model the CLI doesn't list is never passed to
  // `--model`; it reports unconfirmed rather than falling through to "ended".
  if (openRaw.length) return { on: false, model: null, free: false, until: null, why: "model id not confirmed by the installed CLI" };

  const ended = windows.length
    ? windows.reduce((a, b) => (b.untilMs > a.untilMs ? b : a)).until
    : "unknown";
  const off = { on: false, model: null, free: false, until: null };
  if (windows.length) {
    const why = `Devin's free models ended ${ended}; turn on 'may use my Devin plan quota' to keep using it`;
    if (s.constanceDevinPlanQuota === true && readable) {
      if (!live.length) return { ...off, why: "plan quota allowed but the installed CLI lists no models" };
      // `devin models` marks no default, so none is guessed: model stays null
      // with on:true, meaning "pass no --model and let Devin use its own default".
      return { on: true, model: null, free: false, until: null, why: "free windows ended; Devin uses its own default model on your plan quota" };
    }
    return { ...off, why };
  }
  return { ...off, why: "model-catalog.json lists no Devin free windows" };
}

// The real Devin run behind the default probe: one headless `-p` turn pinned
// to `model`, launched exactly the way a Devin job is — launchCommand's argv
// (the same skip-permissions flags, nothing more) inside sandboxLaunch's
// bubblewrap box. The probe has no repo, so its project folder and job tmp
// are fresh empty mktemp dirs, removed afterwards. Returns the spawnSync-shaped
// { code, stdout, stderr } probeModel expects. Never throws.
function devinProbeRun(agent, model, prompt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devin-probe-"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "constance-devin-probe-tmp-"));
  try {
    const argv = launchCommand(agent, prompt, { model });
    if (!argv) return { code: 1, stdout: "", stderr: `${agent} has no launch command` };
    const box = sandboxLaunch(argv, { agent, dir, tmp, env: process.env, keyringAgents: [] });
    const r = spawnSync(box.cmd[0], box.cmd.slice(1), {
      cwd: dir, env: box.env, encoding: "utf8", timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: r.status, stdout: String(r.stdout || ""), stderr: String(r.stderr || "") };
  } catch (e) {
    return { code: 1, stdout: "", stderr: String(e && e.message ? e.message : e) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Default probe: probeModel with a real `devin` run. Injected in tests.
const defaultDevinProbe = ({ model }) => probeModel({ agent: "devin", model, run: devinProbeRun });

// pickDevinModel's verdict, but before it switches Devin to a model different
// from `lastWorking` (the one it last used successfully) the new model must
// pass chooseModel's probe. Same model, no lastWorking, or Devin off -> the
// plain verdict, unchanged. Probe passes -> the verdict's model is kept. Probe
// fails -> the working model is kept and `reason` carries a plain string
// ("stayed on X: Y failed a test (reason)") the caller can show.
export async function pickDevinModelProbed({
  catalog, liveModels, now = Date.now(), settings = {}, limitsReadable = false,
  lastWorking = null, probe, cache,
} = {}) {
  const verdict = pickDevinModel({ catalog, liveModels, now, settings, limitsReadable });
  if (!verdict.on || !verdict.model) return verdict;
  const current = typeof lastWorking === "string" && lastWorking.trim() ? lastWorking.trim() : null;
  if (!current || current === verdict.model) return verdict;

  const choice = await chooseModel({
    agent: "devin", wanted: verdict.model, current,
    probe: probe ?? defaultDevinProbe, cache,
    ...(typeof now === "function" ? { now } : {}),
  });
  if (choice.switched) return { ...verdict, model: choice.model };
  return { ...verdict, model: choice.model, reason: choice.note };
}
