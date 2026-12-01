// Free-window warnings: find agent free tiers ending within 24 h.
export function freeWarnings(catalog, now, preferOrder = []) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const dayMs = 24 * 60 * 60 * 1000;
  const results = [];

  for (const [agentId, agent] of Object.entries(catalog.agents ?? {})) {
    const windows = Array.isArray(agent.freeWindows) ? agent.freeWindows : [];
    for (const w of windows) {
      if (!w.until) continue;
      const untilMs = new Date(w.until).getTime();
      if (Number.isNaN(untilMs)) continue;
      const diffMs = untilMs - nowMs;
      if (diffMs <= 0) continue; // already ended
      if (diffMs > dayMs) continue; // beyond 24 h
      const hoursLeft = Math.ceil(diffMs / (60 * 60 * 1000));
      const takeover = preferOrder.find((id) => id !== agentId) ?? null;
      const modelText = w.model ? ` ${w.model}` : "";
      const untilDate = new Date(untilMs).toUTCString().replace("GMT", "UTC");
      const takeoverText = takeover ? ` ${takeover.charAt(0).toUpperCase() + takeover.slice(1)} takes over.` : " no free agent takes over.";
      const text = `${agentId.charAt(0).toUpperCase() + agentId.slice(1)} free${modelText} ends in ${hoursLeft} h (${untilDate});${takeoverText}`;
      results.push({ agent: agentId, model: w.model ?? null, until: w.until, hoursLeft, takeover, text });
    }
  }

  return results;
}