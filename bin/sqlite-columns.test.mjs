import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeScratchDir } from "./scratch-root.mjs";

let DatabaseSync;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  console.log("sqlite-columns.test.mjs: skipped (node:sqlite unavailable)");
  process.exit(0);
}

const { tableColumns } = await import("./sqlite-columns.mjs");

const dir = makeScratchDir("sqlite-columns-");
if (!dir) {
  console.log("sqlite-columns.test.mjs: skipped (no scratch dir)");
  process.exit(0);
}

try {
  const dbPath = path.join(dir, "t.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)");

  const cols = tableColumns(db, "message");
  assert.ok(cols instanceof Set);
  assert.deepEqual([...cols].sort(), ["data", "id", "session_id", "time_created"]);

  // A table that does not exist: PRAGMA returns no rows -> empty set.
  assert.deepEqual([...tableColumns(db, "no_such_table")], []);

  // A closed connection throws inside prepare -> caught -> empty set.
  db.close();
  assert.deepEqual([...tableColumns(db, "message")], []);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log("sqlite-columns.test.mjs: all assertions passed");
} catch (err) {
  fs.rmSync(dir, { recursive: true, force: true });
  throw err;
}
