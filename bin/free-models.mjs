// free-models.mjs — free models in an agent's own live model list.
//
// model-catalog.json's freeWindows ([{model, until, note}]) say which model is
// free until when. Windows end, and the agent may have a NEW free model the
// catalog doesn't know yet. So once every window has ended, Constance checks
// the agent's live list for models the CLI itself marks free before treating
// the agent as off (bin/devin-model.mjs pickDevinModel's `liveFree`), and the
// collector refetches that list once a window has ended since its last fetch
// (live-models.mjs `catalog` option, refresh-models.mjs).
//
// "Marked free" is strict on purpose: for Devin a model row's bracketed note
// must hold a part that is exactly "Free" ("[262K context, Free]"); words
// like "free trial ended" or "not free" never count. Pure, no IO except
// readLiveFree.
import fs from "node:fs";
import path from "node:path";
import { parseDevinModels } from "./devin-listing.mjs";

const markedFree = (note) => String(note || "").split(/[,;\[\]]/).some((p) => p.trim().toLowerCase() === "free");

// Per agent: raw CLI output -> [{ id, name, note }] of models marked free.
const LISTERS = {
  devin: (raw) => parseDevinModels(raw).filter((m) => markedFree(m.note)).map(({ id, name, note }) => ({ id, name, note })),
};

// The free models in one listing, [] when none, or null when this agent has
// no free-marker parser (its cache entry then carries no `free` field).
export function freeInListing(agentId, raw) {
  const f = LISTERS[agentId];
  if (!f) return null;
  try { return f(String(raw ?? "")); } catch { return []; }
}

export function windowsFor(catalog, agentId) {
  const list = catalog?.agents?.[agentId]?.freeWindows;
  return (Array.isArray(list) ? list : [])
    .filter((w) => w && typeof w === "object" && w.until)
    .map((w) => ({ ...w, untilMs: Date.parse(String(w.until)) }))
    .filter((w) => Number.isFinite(w.untilMs));
}

// True when the agent has free windows and every one of them has ended.
export function allWindowsEnded(catalog, agentId, now = Date.now()) {
  const ws = windowsFor(catalog, agentId);
  return ws.length > 0 && ws.every((w) => w.untilMs <= now);
}

// True when a window ended after `since` (the live list's last fetch, ms) and
// by `now`: the cached list may predate the change, so it is refetched once.
export function windowEndedSince(catalog, agentId, since = 0, now = Date.now()) {
  return windowsFor(catalog, agentId).some((w) => w.untilMs <= now && w.untilMs > (Number(since) || 0));
}

// The `free` list the collector cached for an agent in live-models.json, or
// null when there is none (no parser, never fetched, unreadable file).
export function readLiveFree(stateDir, agentId) {
  try {
    const f = JSON.parse(fs.readFileSync(path.join(stateDir, "live-models.json"), "utf8"))?.[agentId]?.free;
    return Array.isArray(f) ? f.filter((m) => m && typeof m.id === "string" && m.id) : null;
  } catch { return null; }
}
