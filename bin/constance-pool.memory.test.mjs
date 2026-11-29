// Smoke test for bin/constance-pool.mjs. This file used to cover the
// memoryOk gate and the acquire slot path; those had no production caller
// and are being deleted, so their tests were removed. What remains must
// keep the module loadable and exporting its surviving surface.
//
// Note: the shared pool lock is constance-mergelock's withLock, wrapped by
// constance-handouts.mjs's private withPoolLock — constance-pool.mjs itself
// exports no lock helper. POOL_FILE is the surviving export that names the
// pool lock file ("${POOL_FILE}.lock"), so it is the canary asserted here.
import assert from "node:assert/strict";
import * as pool from "./constance-pool.mjs";

assert.equal(pool.POOL_FILE, "devin-pool.json");
