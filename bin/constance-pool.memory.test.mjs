// This file used to test the memoryOk gate and slot acquire/release in
// bin/constance-pool.mjs through a fake /proc. Those functions are dead code
// pending deletion, so every check here was removed. The live pool checks
// (nextInstance, planningAllowed, PLANNING_STOP, POOL_FILE) live in
// constance-pool.test.mjs; copy-slot counting lives in
// constance-handouts.pool.test.mjs. Nothing left to test here.
console.log("constance-pool.memory: nothing to test");
