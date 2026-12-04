// Shared helper for the local SQLite readers (kilo-usage.mjs,
// opencode-usage.mjs): column names of a table, as a Set. A missing table
// or a database that rejects the PRAGMA returns an empty set — callers
// treat "no columns" as "store not present" rather than throwing.
export function tableColumns(conn, table) {
  try {
    return new Set(conn.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
  } catch {
    return new Set();
  }
}
