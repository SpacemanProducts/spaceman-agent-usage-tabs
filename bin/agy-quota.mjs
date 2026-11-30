// Antigravity's quota reply -> one bar per pool and window. Google groups quota into POOLS (Gemini models; Claude and GPT
// models), each with its own buckets (a 5-hour session window, a weekly window). Every bucket Google reports becomes its
// own bar, titled "<pool> Session" or "<pool> Weekly"; nothing is merged and nothing is invented. An untouched bucket
// (remainingFraction 1) still shows as a bar at 0% used, and a bucket with no resetTime keeps resetsAt "" and carries a
// resetNote rather than an invented time.
const clamp01 = (n) => Math.max(0, Math.min(1, n));

export const used = (b) => {
  if (!b || b.disabled === true) return null;
  const r = b.remainingFraction ?? b.remaining_fraction;
  if (r === undefined || r === null) return (b.resetTime || b.reset_time) ? 1 : null;
  const n = Number(r);
  return Number.isFinite(n) ? clamp01(1 - n) : null;
};
export const resetOf = (b) => { const d = new Date(b.resetTime || b.reset_time || ""); return isNaN(d.getTime()) ? "" : d.toISOString(); };
const windowOf = (b) => `${b.window || ""} ${b.bucketId || ""} ${b.displayName || ""}`;
// Weekly when window/bucketId/displayName say "week"; a 5h/5-hour/session bucket (or anything not weekly) is a Session.
const isWeekly = (b) => /week/i.test(windowOf(b));
export const poolLabel = (name) => { const n = String(name || "").trim(); return /gemini/i.test(n) ? "Gemini" : (/claude|gpt/i.test(n) ? "Claude/GPT" : n || "Other"); };

export function quotaGroups(q) {
  let groups = Array.isArray(q?.groups) ? q.groups.filter((g) => g && typeof g === "object") : [];
  if (!groups.length && Array.isArray(q?.buckets)) groups = [{ displayName: "Gemini", buckets: q.buckets }];
  return groups;
}

// What real accounts report (checked 2026-11-28):
//  - Free: the Claude/GPT pool reports BOTH its 5-hour and weekly buckets, each at remainingFraction 1 with no resetTime
//    (the reset time only appears after first use). Both show as 0%-used bars with a resetNote.
//  - Ultra: a real paid account (2026-11-22) showed the Claude/GPT weekly pool and no Gemini limit. That request named
//    itself plain "antigravity", which Google answers without the Gemini pool (see agy.mjs). Gemini and 5-hour buckets
//    are so far tested only with made-up data; each becomes its own bar.
//  - A bucket Google reports without a usable figure (disabled, or no remainingFraction and no resetTime) is skipped:
//    no data, no bar.
export function parseQuota(q) {
  const limits = [];
  for (const g of quotaGroups(q)) {
    const label = poolLabel(g.displayName);
    const rows = [];
    for (const b of Array.isArray(g.buckets) ? g.buckets : []) {
      const u = used(b); if (u === null) continue;
      const resetsAt = resetOf(b);
      const row = { title: `${label} ${isWeekly(b) ? "Weekly" : "Session"}`, percent: u, resetsAt };
      if (resetsAt === "" && !(b.resetTime || b.reset_time)) row.resetNote = "reset time appears after first use";
      rows.push(row);
    }
    rows.sort((a, b) => a.title.endsWith("Weekly") - b.title.endsWith("Weekly"));   // Session, then Weekly
    limits.push(...rows);
  }
  return limits;
}
