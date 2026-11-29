// Constance's top tiles: the four glanceable numbers above her panel —
// done, running, the lead's binding limit window, and the rate tile.
// Pure: the caller gathers the numbers (job counts, the brain's pace
// windows, the leverage meter, accepted jobs and hours); this module only
// picks which window binds and words each tile. Nothing here guesses a
// plan, a window or a number: what isn't reported shows "unknown" or "—"
// with a plain reason in the hint.
//
// tiles(input) -> [{ id, label, value, hint }] in panel order. On a large
// plan (isLargePlan) the rate tile becomes "accepted/hour"; smaller plans
// keep the panel's usual "per 1%" labels and values.
import { fmtTokens } from "./constance-tokens.mjs";

// What each limit-window kind is called in a hint. A kind we don't know
// falls back to the window's own title, never to an assumed window.
const KIND_PHRASE = {
  "5h": "5-hour window",
  weekly: "weekly window",
  monthly: "monthly window",
  credits: "credit balance",
};

// A reported number, or null. null/""/booleans/objects are "not reported",
// never 0 — Number(null) is 0 and would fake a reading.
const num = (v) => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "object") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

// A window's reset time as ms, or null when it has none (sorts last on ties).
const resetMs = (w) => {
  const r = w && w.resetsAt;
  if (r === null || r === undefined || r === "") return null;
  const t = typeof r === "number" ? r : new Date(String(r)).getTime();
  return Number.isFinite(t) ? t : null;
};

// The window that binds first: the 5-hour one when the lead has it (that is
// the window the panel has always shown), else the highest used fraction,
// ties broken by the earliest reset. Windows without a readable `used`
// fraction don't count.
function pickWindow(leadWindows) {
  const ws = (Array.isArray(leadWindows) ? leadWindows : [])
    .filter((w) => w && num(w.used) !== null);
  if (!ws.length) return null;
  const five = ws.find((w) => w.kind === "5h");
  if (five) return five;
  return ws.slice().sort((a, b) =>
    num(b.used) - num(a.used) || (resetMs(a) ?? Infinity) - (resetMs(b) ?? Infinity))[0];
}

// The tile's label: the window's own title with a lowercase first letter,
// so "Session" reads "session" exactly like the panel's tile today.
const windowLabel = (w) => {
  const title = String((w && w.title) || "").trim();
  if (title) return title[0].toLowerCase() + title.slice(1);
  return { "5h": "session", weekly: "weekly", monthly: "monthly", credits: "credits" }[w && w.kind] || "limit";
};

const windowHint = (w) => {
  const phrase = KIND_PHRASE[w && w.kind]
    || (w && w.title ? `${String(w.title).trim()} window` : "limit window");
  return `How much of the Lead Chef's ${phrase} is used.`;
};

function doneTile(input) {
  const d = input.done;
  const value = typeof d === "string" && d.trim() ? d.trim()
    : num(d) !== null ? String(num(d)) : "—";
  return { id: "done", label: "done", value, hint: "Jobs finished and reviewed this goal." };
}

function runningTile(input) {
  const r = num(input.running);
  const m = num(input.maxRunning);
  const value = r === null ? "—" : m === null ? String(r) : `${r}/${m}`;
  return { id: "running", label: "running", value, hint: "Worker jobs running right now, out of the slots free." };
}

function limitTile(input) {
  const w = pickWindow(input.leadWindows);
  if (!w) {
    return { id: "session", label: "session", value: "unknown",
      hint: "The Lead Chef's usage windows can't be read right now." };
  }
  const used = num(w.used);
  const value = used === null ? "unknown" : `${Math.round(used * 100)}%`;
  return { id: windowLabel(w), label: windowLabel(w), value,
    hint: value === "unknown" ? "The Lead Chef's window is reported but its used share isn't." : windowHint(w) };
}

function rateTile(input, large) {
  if (!large) {
    const p = num(input.leverageTokensPer1);
    return { id: "per 1%", label: "per 1%",
      value: p === null ? "—" : fmtTokens(p),
      hint: "Worker tokens produced for each 1% of the Lead Chef's session." };
  }
  const hours = num(input.hours);
  const accepted = num(input.acceptedJobs);
  if (hours === null || hours <= 0) {
    return { id: "accepted/hour", label: "accepted/hour", value: "unknown",
      hint: "No hours have been recorded for this goal yet, so accepted jobs per hour can't be measured." };
  }
  if (accepted === null) {
    return { id: "accepted/hour", label: "accepted/hour", value: "unknown",
      hint: "Accepted jobs aren't counted yet, so the hourly rate can't be measured." };
  }
  return { id: "accepted/hour", label: "accepted/hour", value: (accepted / hours).toFixed(1),
    hint: "Worker jobs the Lead Chef accepted per hour this goal." };
}

// The four top tiles in order: done, running, the lead's limit window,
// then the rate tile ("per 1%" on smaller plans, "accepted/hour" on large
// ones — see isLargePlan).
export function tiles(input = {}) {
  const i = input && typeof input === "object" ? input : {};
  const large = i.largePlan === true;
  return [doneTile(i), runningTile(i), limitTile(i), rateTile(i, large)];
}

// A large plan is one the catalog prices at $100/month or more, or one
// whose windows don't include a 5-hour one (big plans meter weekly or
// monthly instead). Reads only the entry's own fields — never a plan name —
// and an unknown or missing entry is not large.
export function isLargePlan(planEntry) {
  if (!planEntry || typeof planEntry !== "object") return false;
  const price = num(planEntry.priceUsdMonth);
  if (price !== null && price >= 100) return true;
  const wins = Array.isArray(planEntry.windows) ? planEntry.windows : null;
  if (wins && wins.length) {
    const has5h = wins.some((w) => {
      if (typeof w === "string") return w.trim().toLowerCase() === "5h";
      if (w && typeof w === "object") {
        return [w.kind, w.id, w.title, w.window].some((f) => typeof f === "string" && f.trim().toLowerCase() === "5h");
      }
      return false;
    });
    if (!has5h) return true;
  }
  return false;
}
