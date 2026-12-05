// devin-listing.mjs — parse `devin models` output. Pure and import-free so
// both bin/devin-model.mjs (the launch pick) and bin/free-models.mjs (the
// collector's free-model scan) can use it.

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

