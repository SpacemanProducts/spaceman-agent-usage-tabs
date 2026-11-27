// Constance improve-steer: did a self-improvement fix actually move its number?
//
// compare(prev, cur) diffs two productivity records — the shape is
//   { jobsPerHour, sentBack, devinTokens, metric: { filledPct, avgDevins } }
// where any field may be missing, null or the literal 'not available'
// (same honesty rule as bin/constance-productivity.mjs: a number that isn't
// known stays unknown, never guessed). It returns one entry per number:
//   { before, after, delta, better }
// before/after are the numeric readings (null when that side isn't
// available); delta is after - before; better is a boolean — true when the
// move went the good way — and is null whenever either side is 'not
// available' (delta is null then too, so a verdict can never be invented).
//
// Directions: jobsPerHour, devinTokens, metric.filledPct and metric.avgDevins
// improve when they rise; sentBack improves when it falls.
//
// verdict(fix, comparison) reads the number a fix named (fix.number, or the
// fix itself as a string) out of a compare() result and answers
// 'helped' | 'hurt' | 'no change' | 'not measurable'.

// name -> [reader(record), "up" | "down"]. Leaf names are the comparison
// keys; verdict() also accepts fixes that say "metric.filledPct".
const METRICS = [
  ["jobsPerHour", (r) => r.jobsPerHour, "up"],
  ["sentBack", (r) => r.sentBack, "down"],
  ["devinTokens", (r) => r.devinTokens, "up"],
  ["filledPct", (r) => r.metric && r.metric.filledPct, "up"],
  ["avgDevins", (r) => r.metric && r.metric.avgDevins, "up"],
];

const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v && typeof v === "object" && typeof v.value === "number") return num(v.value);
  return null; // 'not available', strings, null, undefined, junk
};

const read = (record, name, get) => {
  const r = record && typeof record === "object" ? record : {};
  return num(get(r));
};

// compare(prev, cur) -> { numberName: { before, after, delta, better } }.
// Either record may be null; every missing side reads as null.
export function compare(prev, cur) {
  const out = {};
  for (const [name, get, dir] of METRICS) {
    const before = read(prev, name, get);
    const after = read(cur, name, get);
    const measurable = before !== null && after !== null;
    const delta = measurable ? after - before : null;
    out[name] = {
      before,
      after,
      delta,
      better: measurable ? (dir === "down" ? delta < 0 : delta > 0) : null,
    };
  }
  return out;
}

// Find a compare() entry for a fix's number name: exact key first, then a
// "metric."-prefixed or leaf match, all case-insensitive.
function lookup(comparison, name) {
  if (!comparison || typeof comparison !== "object" || name === null || name === undefined) return null;
  const want = String(name).trim();
  if (!want) return null;
  const leaf = want.split(".").pop().toLowerCase();
  for (const key of Object.keys(comparison)) {
    const k = key.toLowerCase();
    if (k === want.toLowerCase() || k === `metric.${leaf}` || k === leaf || k.split(".").pop() === leaf) {
      const e = comparison[key];
      if (e && typeof e === "object") return e;
    }
  }
  return null;
}

// verdict(fix, comparison): the fix names its number as fix.number (a bare
// string works too). 'not measurable' when the number or either reading is
// missing, 'no change' on a zero delta, else 'helped'/'hurt' by `better`.
export function verdict(fix, comparison) {
  const name = typeof fix === "string" ? fix : fix && typeof fix === "object" ? (fix.number ?? fix.metric ?? fix.name) : null;
  const e = lookup(comparison, name);
  if (!e || e.better === null || e.better === undefined) return "not measurable";
  if (e.delta === 0) return "no change";
  return e.better ? "helped" : "hurt";
}
