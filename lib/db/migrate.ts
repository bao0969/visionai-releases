/**
 * Schema changes that two servers can run at the same moment.
 *
 * Neither SQLite nor Turso supports `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`,
 * so every caller had to invent something. Both inventions were wrong in
 * opposite directions:
 *
 * - read `PRAGMA table_info` and then ALTER. Two instances cold-starting
 *   together both read the old shape and both run the ALTER; the loser gets
 *   "duplicate column name" out of a migration that had in fact succeeded. Where
 *   that sits inside a lazy `getDatabase()`, it is fatal — on Vercel the loser
 *   answers 503 for a schema change a peer already completed.
 *
 * - ALTER inside `try { } catch { }`. Race-proof, and blind: a missing table, a
 *   permission error, a lost connection and a typo in the column definition all
 *   look exactly like "already present", and the store then runs against a
 *   schema that never got the column.
 *
 * What tells the two apart is the schema itself. Try the change; if it fails,
 * look again. A column that is now there means a peer won the race and the
 * migration is done. A column that is still missing means the error was real,
 * and it is rethrown — on Turso and on Vercel there is no safe fallback, and
 * pretending otherwise is how a deployment ends up querying columns it does not
 * have.
 */

import type { DatabaseAdapter } from './adapter.ts';

/** Table and column names are interpolated into SQL, so they may not come from
 * user input. Checked rather than trusted, because a migration list is the kind
 * of thing that grows. */
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export async function tableColumns(database: DatabaseAdapter, table: string): Promise<Set<string>> {
  if (!SAFE_IDENTIFIER.test(table)) throw new Error(`[migrate] Tên bảng không hợp lệ: ${table}`);
  const result = await database.execute({ sql: `PRAGMA table_info(${table})` });
  return new Set(result.rows.map((row) => String(row.name)));
}

/**
 * Add `column` to `table` unless it is already there, tolerating a peer adding
 * it at the same moment and nothing else.
 *
 * Returns true when this call was the one that added it — useful to a caller
 * that wants to backfill, and to a test that wants to know who won.
 */
export async function addColumnIfMissing(
  database: DatabaseAdapter,
  table: string,
  column: string,
  definition: string,
): Promise<boolean> {
  if (!SAFE_IDENTIFIER.test(column)) throw new Error(`[migrate] Tên cột không hợp lệ: ${column}`);
  if ((await tableColumns(database, table)).has(column)) return false;

  try {
    await database.execute({ sql: `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}` });
    return true;
  } catch (error) {
    // The only failure that is not a failure: someone else added it first.
    if ((await tableColumns(database, table)).has(column)) return false;
    throw error;
  }
}
