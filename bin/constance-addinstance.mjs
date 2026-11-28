// constance-addinstance.mjs — "add Constance B, then C" from the panel without a
// terminal. statusview lists only instances whose state dir exists, and nothing
// else creates B or C: this picks the next missing one, makes its state dir and
// reports which it added. A is always there; when all three exist it says
// { full: true } instead. It never writes inside an instance that already
// exists — the only side effect is the one new directory.
import fs from "node:fs";
import { stateDir as baseStateDir } from "./constance-jobs.mjs";
import { INSTANCES, stateDir as instStateDir } from "./constance-instances.mjs";

export function addInstance({ env = process.env } = {}) {
  const base = baseStateDir(env);
  for (const id of INSTANCES) {
    const dir = instStateDir(id, base);
    if (fs.existsSync(dir)) continue;
    fs.mkdirSync(dir, { recursive: true });
    return { id };
  }
  return { full: true };
}
