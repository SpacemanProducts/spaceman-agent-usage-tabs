// Constance sandbox levels: how much of a worker's sandbox the owner relaxes,
// per agent and per project (settings.json `constanceSandboxLevels`). Pure — no
// fs, no spawn, no clock of its own: `now` is injected, and any path checks that
// need the real home folder take it from `opts.home`. The wiring job decides
// what to do with the answer; nothing here ever turns a level on by itself.
//
//   strict    (default) exactly today's sandbox: project + the agent's own
//             config/login folders writable, everything else read-only,
//             network on (each agent reaches its own API), no D-Bus,
//             ssh-agent or display.
//   extended  the same sandbox plus named extra READ-ONLY paths (extraRead).
//             Never a write path, never the home folder or "/". The network
//             field is kept for a future no-network Strict and changes
//             nothing today. With network on, the sandbox can no longer
//             promise "no push" or "no spend" — describe() says so.
//   host      no sandbox at all. Only for ONE agent and ONE project folder,
//             must carry an expiresAt no more than MAX_HOST_MS (24 h) after
//             setAt, shows a red banner, and every use gets logged by the
//             caller. Until then the three promises ("no push", "no spend",
//             "no home writes") cannot be kept at all.
//
// Settings shape:
//   constanceSandboxLevels: [{ agent, project, level, extraRead: [...],
//                              network: bool, setAt, expiresAt }]
// agent/project are a concrete name/folder or "*" (a global entry). A "*" (or
// missing) agent or project is fine for strict/extended but never for host.
import os from "node:os";
import path from "node:path";

export const MAX_HOST_MS = 24 * 60 * 60 * 1000;
export const LEVELS = ["strict", "extended", "host"];
const RANK = { strict: 0, extended: 1, host: 2 };

const under = (child, parent) =>
  typeof child === "string" && typeof parent === "string" &&
  (child === parent || child.startsWith(parent.endsWith("/") ? parent : parent + "/"));

const parseTime = (v) => {
  const t = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : NaN;
};

const iso = (ms) => new Date(ms).toISOString();

// Is `raw` an absolute path that is safe to bind read-only? The home folder
// itself, anything containing it ("/", "/home", ...) and anything inside it are
// all refused — inside the sandbox the home is an empty tmpfs, and a read-only
// bind of a real-home path would punch a hole in it. The project folder (and
// anything overlapping it) is refused too: it is already covered, writable.
function badReadPath(raw, { home = "", project = "" } = {}) {
  if (typeof raw !== "string" || !path.isAbsolute(raw)) return "must be an absolute path";
  const p = path.resolve(raw);
  if (p === "/") return "can't be /";
  const h = home ? path.resolve(home) : "";
  if (h && (under(h, p) || under(p, h))) return "can't be the home folder, inside it, or a folder containing it";
  const pr = project ? path.resolve(project) : "";
  if (pr && pr !== "*" && (under(p, pr) || under(pr, p))) return "overlaps the project folder, which the sandbox already covers";
  return "";
}

// Every problem with one settings entry, as plain strings (empty = usable).
// `opts.home`/`opts.project` let the caller inject the real folders; without
// them the home/project overlap checks are skipped.
export function validateEntry(entry, now = Date.now(), opts = {}) {
  // A caller that forgets the home folder still gets the home check: fail closed.
  if (!opts || typeof opts !== "object") opts = {};
  if (!opts.home) opts = { ...opts, home: os.homedir() };
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return ["entry must be an object"];
  const errors = [];
  const { agent, project, level } = entry;
  if (typeof agent !== "string" || !agent.trim()) errors.push("agent must be an agent name or '*'");
  if (typeof project !== "string" || !project.trim()) errors.push("project must be a folder path or '*'");
  if (!LEVELS.includes(level)) errors.push(`level must be one of: ${LEVELS.join(", ")}`);
  if (level === "host") {
    if (agent === "*" || project === "*" || !agent || !project) {
      errors.push("a host level must name one agent and one folder");
    } else if (typeof project === "string") {
      const pr = path.resolve(project);
      const h = path.resolve(opts.home);
      if (!path.isAbsolute(project)) errors.push("a host level's folder must be an absolute path");
      else if (pr === "/" || under(h, pr)) errors.push("a host level's folder can't be /, the home folder or a folder containing it");
    }
    const setAt = parseTime(entry.setAt);
    const expiresAt = parseTime(entry.expiresAt);
    if (!Number.isFinite(setAt)) errors.push("a host level needs a valid setAt");
    if (!Number.isFinite(expiresAt)) {
      errors.push("a host level must carry an expiresAt");
    } else {
      if (Number.isFinite(setAt)) {
        if (expiresAt <= setAt) errors.push("expiresAt must be after setAt");
        else if (expiresAt - setAt > MAX_HOST_MS) errors.push("a host level can't last more than 24 h after it was set");
      }
      if (expiresAt <= now) errors.push(`host level expired at ${iso(expiresAt)}`);
    }
  }
  if (level !== "host" && entry.expiresAt !== undefined && entry.expiresAt !== null) {
    const exp = parseTime(entry.expiresAt);
    if (!Number.isFinite(exp)) errors.push("expiresAt must be a valid time");
    else if (exp <= now) errors.push(`${level} level expired at ${iso(exp)}`);
  }
  if (entry.extraRead !== undefined) {
    if (!Array.isArray(entry.extraRead)) {
      errors.push("extraRead must be a list of absolute paths");
    } else {
      const po = { ...opts, project: opts.project ?? project };
      for (const raw of entry.extraRead) {
        const why = badReadPath(raw, po);
        if (why) errors.push(`extraRead ${JSON.stringify(raw)} ${why}`);
      }
    }
  }
  if (entry.network !== undefined && typeof entry.network !== "boolean") errors.push("network must be true or false");
  return errors;
}

// The level in force for one agent in one project folder. Always returns the
// full shape; `level` is "strict" unless a usable extended/host entry matches.
// `why` is a plain sentence: what matched, or exactly why we fell back.
export function resolveLevel(settings, agent, project, now = Date.now(), opts = {}) {
  const strict = (why) => ({ level: "strict", extraRead: [], network: false, expiresAt: null, banner: false, why });
  const list = Array.isArray(settings?.constanceSandboxLevels) ? settings.constanceSandboxLevels : [];
  const proj = typeof project === "string" && project.trim() ? path.resolve(project) : "";
  const sameProject = (p) =>
    p === project || (typeof p === "string" && proj && p !== "*" && path.resolve(p) === proj);
  const candidates = list.filter(
    (e) => e && typeof e === "object" &&
      (e.agent === "*" || e.agent === agent) &&
      (e.project === "*" || sameProject(e.project))
  );
  if (!candidates.length) return strict(`no sandbox level set for ${agent} in ${project || "?"}; the standard sandbox applies`);

  // Best usable entry wins (host > extended > strict); ties keep settings order.
  const assessed = candidates.map((e) => {
    const rank = RANK[e?.level] ?? -1;
    if (rank < 0) return { e, rank, problem: `unknown level ${JSON.stringify(e?.level)}` };
    const errors = validateEntry(e, now, opts);
    if (errors.length) return { e, rank, problem: errors[0] };
    return { e, rank, problem: "" };
  });
  const usable = assessed.filter((a) => !a.problem).sort((a, b) => b.rank - a.rank);
  if (!usable.length) {
    const worst = assessed.reduce((a, b) => (b.rank > a.rank ? b : a));
    return strict(`${worst.problem} — falling back to the standard sandbox`);
  }
  const best = usable[0];
  // A higher level that can't be used right now is worth a note in `why`.
  const blocked = assessed.filter((a) => a.problem && a.rank > best.rank)
    .sort((a, b) => b.rank - a.rank)[0];
  const note = blocked ? ` (${blocked.problem})` : "";
  const e = best.e;
  if (best.rank === 2) {
    return {
      level: "host",
      extraRead: [],
      network: true,
      expiresAt: e.expiresAt ?? null,
      banner: true,
      why: `host level for ${e.agent} in ${e.project} until ${iso(parseTime(e.expiresAt))} — no sandbox${note}`,
    };
  }
  if (best.rank === 1) {
    return {
      level: "extended",
      extraRead: (Array.isArray(e.extraRead) ? e.extraRead : []).map((p) => path.resolve(p)),
      network: e.network === true,
      expiresAt: e.expiresAt ?? null,
      banner: false,
      why: `extended level for ${e.agent} in ${e.project}${note}`,
    };
  }
  return strict(`strict level set for ${e.agent} in ${e.project}${note}`);
}

// Plain-language description of what one entry exposes and which of the three
// promises ("no push", "no spend", "no home writes") it can no longer keep.
export function describe(entry) {
  const level = LEVELS.includes(entry?.level) ? entry.level : "strict";
  if (level === "extended") {
    const exposes = (Array.isArray(entry.extraRead) ? entry.extraRead : [])
      .map((p) => `read-only access to ${p}`);
    if (entry.network === true) exposes.push("network is already on in Strict — the sandbox never cuts it");
    return { exposes, brokenPromises: [] };
  }
  if (level === "host") {
    return {
      exposes: ["no sandbox at all: the agent runs on the host with the owner's full session — home folder, network and every login"],
      brokenPromises: ["no push", "no spend", "no home writes"],
    };
  }
  return {
    exposes: ["network: on (the sandbox never cuts it); push is blocked by read-only git data and no ssh-agent"],
    brokenPromises: [],
  };
}
