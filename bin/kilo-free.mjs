// Kilo (opencode-based) free-model guard for Constance worker runs.
// Kilo bills per token for paid models; a Constance copy must only ever run a
// model we KNOW is free, and must fail the job if the run reports otherwise.
// Rules (unknown is never free; anything that might cost money is not free):
//  - id "kilo-auto/free", or ending ":free" / "/free"  -> free, UNLESS the
//    models-cache entry reports a real (positive) cost, which vetoes the id
//  - a models-cache entry (~/.cache/kilo/models.json shape) whose cost.input
//    and cost.output are both reported 0 AND which is explicitly tagged free
//    -> free; null/false/"" cost fields are unknown, never zero
//  - anything else -> not free
// kiloArgs() builds the headless `kilo run` argv (verified against
// `kilo run --help` on kilo 7.8.32: -m/--model provider/model,
// --format json for raw events, --auto to approve permissions).
// costCheck() scans the JSON event stream and reports the first sign of a
// paid model or a non-zero cost so the job can be failed instead of billed.

const FREE_ID = /(^|[/])free$|:free$/i;

function tagFree(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.free === true) return true;
  for (const key of ["tag", "tags", "labels"]) {
    const v = entry[key];
    const list = Array.isArray(v) ? v : v == null ? [] : [v];
    if (list.some((t) => typeof t === "string" && t.trim().toLowerCase() === "free")) return true;
  }
  return false;
}

// A cost field the source actually reported as a number (a numeric string
// counts as the number it spells). null/false/""/objects are unknown, never 0.
function costNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// The cache entry reports a real (positive) cost anywhere under cost.* —
// that vetoes even a ":free"-looking id.
function reportsCost(entry) {
  const c = entry?.cost;
  if (!c || typeof c !== "object") return false;
  return Object.values(c).some((v) => {
    const n = costNum(v);
    return n !== null && n > 0;
  });
}

function zeroCost(entry) {
  const c = entry?.cost;
  if (!c || typeof c !== "object") return false;
  return costNum(c.input) === 0 && costNum(c.output) === 0;
}

// id: "provider/model" string. entry: optional models-cache model object.
export function isFreeModel(id, entry) {
  if (typeof id !== "string" || !id.trim()) return false;
  if (entry && typeof entry === "object" && reportsCost(entry)) return false;
  const norm = id.trim().toLowerCase();
  if (norm === "kilo-auto/free" || FREE_ID.test(norm)) return true;
  return zeroCost(entry) && tagFree(entry);
}

function itemId(item) {
  if (typeof item === "string") return item;
  if (!item || typeof item !== "object") return null;
  if (typeof item.id === "string") return item.id;
  if (typeof item.modelID === "string")
    return item.providerID ? `${item.providerID}/${item.modelID}` : item.modelID;
  return null;
}

const toItems = (list) => (Array.isArray(list) ? list : []).map((item) => {
  const id = itemId(item);
  if (!id) return null;
  const entry = item && typeof item === "object" ? (item.entry ?? (item.cost ? item : undefined)) : undefined;
  return { id, entry };
}).filter(Boolean);

// Real `kilo models` ids carry the provider prefix: prefer kilo/kilo-auto/free,
// but a bare kilo-auto/free in a list still counts as the same auto router.
function chooseFree(items) {
  const auto = items.find((i) => i.id.toLowerCase() === "kilo/kilo-auto/free" && isFreeModel(i.id, i.entry))
    || items.find((i) => i.id.toLowerCase() === "kilo-auto/free" && isFreeModel(i.id, i.entry));
  if (auto) return auto.id;
  const free = items.find((i) => isFreeModel(i.id, i.entry));
  return free ? free.id : null;
}

// The id a kilo launch falls back to when no list proves a better free one:
// kilo's own auto router, which only ever routes to free models.
export const KILO_DEFAULT_MODEL = "kilo/kilo-auto/free";

// list: strings, {id, entry?}, or {providerID, modelID} objects.
// opts.live is the agent's live model list (the collector's `kilo models`
// cache), consulted only when `list` itself yields no pick. Its {id,name}
// entries carry no cost/tag data, so only explicitly free ids qualify there.
// opts.fallback is returned when neither list proves a free model.
// Returns the chosen model id (string) or null.
export function pickFreeModel(list, { live, fallback = null } = {}) {
  const pick = chooseFree(toItems(list)) || (Array.isArray(live) ? chooseFree(toItems(live)) : null);
  if (pick) return pick;
  return typeof fallback === "string" && fallback.trim() ? fallback.trim() : null;
}

// Headless args for `kilo run`. Throws on anything not provably free.
export function kiloArgs(prompt, model) {
  const id = typeof model === "string" ? model : itemId(model);
  const entry = model && typeof model === "object" ? (model.entry ?? (model.cost ? model : undefined)) : undefined;
  if (!isFreeModel(id, entry)) throw new Error(`kilo model "${id ?? model}" is not a known free model`);
  return ["run", "--format", "json", "--auto", "-m", id, String(prompt)];
}

// Iterative pre-order walk: every object in the parsed event, no depth cap —
// a paid signal nested past any fixed limit must still be seen.
function* records(obj) {
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    yield cur;
    const kids = Object.values(cur).filter((v) => v && typeof v === "object");
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

// Depth of a JSON fragment's open {/[ brackets, ignoring string contents.
// null when the fragment ends inside an unterminated string (a raw newline
// inside a JSON string is invalid, so that doc can never parse).
function braceDepth(s) {
  let depth = 0, str = false, esc = false;
  for (const ch of s) {
    if (str) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') str = false;
    } else if (ch === '"') str = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return str ? null : depth;
}

// Scans kilo run --format json output (one JSON event per line, but tolerant
// of a single pretty-printed doc spanning several lines). Returns
// {paid:true, reason} on the first non-free model or cost > 0, else null.
export function costCheck(outputText) {
  const scan = (events) => {
    for (const ev of Array.isArray(events) ? events : [events]) {
      for (const r of records(ev)) {
        if (typeof r.modelID === "string" && r.modelID) {
          const id = r.providerID ? `${r.providerID}/${r.modelID}` : r.modelID;
          if (!isFreeModel(id)) return { paid: true, reason: `non-free model ${id}` };
        }
        // cost may be a scalar or a {input, output, ...} object; every
        // reported numeric field is checked like the number it spells.
        const costFields = r.cost && typeof r.cost === "object" ? Object.values(r.cost) : [r.cost];
        for (const v of costFields) {
          const n = costNum(v);
          if (n !== null && n > 0) return { paid: true, reason: `cost ${n} reported` };
        }
      }
    }
    return null;
  };
  // Buffer lines until a {/[ ... }/] doc is complete, then parse it whole.
  let buf = "";
  for (const line of String(outputText || "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (!buf || t[0] === "{" || t[0] === "[") {
      // Junk lines are skipped; a new doc starting while the old one is
      // still open means the old buffer was malformed, so drop it.
      if (!buf && t[0] !== "{" && t[0] !== "[") continue;
      buf = t;
    } else {
      buf += "\n" + t;
    }
    let events;
    try { events = JSON.parse(buf); } catch {
      const depth = braceDepth(buf);
      if (depth === null || depth <= 0) buf = ""; // closed or unfixable: drop
      continue;
    }
    buf = "";
    const hit = scan(events);
    if (hit) return hit;
  }
  return null;
}
