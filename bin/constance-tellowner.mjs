// constance-tellowner.mjs — the quiet desktop notice every Constance part uses
// (item 7 of the constance.mjs breakup). Split out of bin/constance.mjs and
// bin/constance-stuckrun.mjs, which each kept an identical private copy.
// Quiet by design: no sound, only the reset cha-ching makes noise.
import { spawnSync } from "node:child_process";
import { ENV } from "./constance-ctx.mjs";

// Quiet desktop notice (no sound: only the reset cha-ching makes noise).
export function tellOwner(title, body) {
  try { spawnSync("notify-send", ["-a", "Constance", "-t", "10000", "-u", "normal", "-i", "dialog-warning", "-h", "boolean:suppress-sound:true", title, body], { env: ENV, timeout: 5000, stdio: "ignore" }); } catch {}
}
