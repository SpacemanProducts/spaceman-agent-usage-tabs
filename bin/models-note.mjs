import { staleNote } from "./model-catalog.mjs";

const DAY = 86400000;

// A one-line freshness note for the models panel: "" while the catalog and this agent's
// live model list are both fresh (14 days or less) or undated; otherwise a short note
// naming whichever source is old, catalog first. Never throws on null or garbage input.
export function modelsNote(arg = {}) {
  const { catalog, liveAt, now = Date.now() } = arg || {};
  const t = Number.isFinite(now) ? now : Date.now();
  const parts = [];
  const cat = staleNote(catalog, t);
  if (cat) parts.push(cat);
  if (typeof liveAt === "number" && Number.isFinite(liveAt) && liveAt !== 0) {
    const age = t - liveAt;
    if (age > 14 * DAY) parts.push(`Live model list checked ${Math.floor(age / DAY)} days ago.`);
  }
  return parts.join(" ");
}
