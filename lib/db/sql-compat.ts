/**
 * The SQL this application needs a database to support, as runnable checks.
 *
 * Everything was written against SQLite, and several of the things it relies on
 * are not plain SQL: `PRAGMA table_info` decides whether a migration runs,
 * partial unique indexes are what stop two servers recording the same sighting
 * twice, `RETURNING` is what makes the failed-login counter atomic, and
 * `LIMIT -1 OFFSET` is what the storage ceilings are built from. libSQL is a
 * SQLite fork, so these are all expected to work on Turso — but the failure mode
 * if one does not is bad enough to be worth checking rather than assuming: the
 * first request after a deploy throws inside a lazy initialiser, and the feature
 * is simply gone.
 *
 * Kept here rather than in the script that runs them so the checks themselves
 * can be tested against SQLite. SQLite is the reference: if a check fails there,
 * the check is wrong, and a check that is wrong about Turso is worse than none.
 */

import type { DatabaseAdapter } from './adapter.ts';

/** Scratch table. Named so a leftover row is obviously ours and obviously safe
 * to drop. */
export const PROBE_TABLE = 'visionai_doctor_probe';

export const PROBE_TABLE_DDL =
  `CREATE TABLE IF NOT EXISTS ${PROBE_TABLE} (id TEXT PRIMARY KEY, n INTEGER NOT NULL, tag TEXT)`;

export type CompatibilityCheck = Readonly<{
  name: string;
  /** What stops working when this is unsupported. Named so a failure is a
   * decision about the deployment, not a puzzle. */
  feature: string;
  run: (database: DatabaseAdapter) => Promise<void>;
}>;

export type CheckResult =
  | Readonly<{ check: CompatibilityCheck; ok: true }>
  /** `error` as thrown, so the caller decides how much of it to show. The adapter
   * puts the useful detail on `cause` and keeps it out of `message`; a terminal
   * can afford more of it than a response body can. */
  | Readonly<{ check: CompatibilityCheck; ok: false; reason: string; error: unknown }>;

export const SQL_COMPATIBILITY_CHECKS: readonly CompatibilityCheck[] = [
  {
    name: 'PRAGMA table_info trả về hàng',
    feature: 'mọi migration thêm cột (addColumnIfMissing)',
    run: async (database) => {
      await database.execute({ sql: PROBE_TABLE_DDL });
      const result = await database.execute({ sql: `PRAGMA table_info(${PROBE_TABLE})` });
      if (!result.rows.length) {
        throw new Error('PRAGMA không trả hàng nào; addColumnIfMissing() sẽ luôn tưởng là thiếu cột');
      }
      if (!result.rows.some((row) => String(row.name) === 'id')) {
        throw new Error('PRAGMA có trả hàng nhưng không có cột "name" như mong đợi');
      }
    },
  },
  {
    name: 'INSERT ... ON CONFLICT DO UPDATE ... RETURNING',
    feature: 'đếm số lần đăng nhập sai một cách nguyên tử',
    run: async (database) => {
      // Start from a known state. These checks are run by a person poking at a
      // deployment, quite possibly twice in a row, and a second run that reports
      // failures because of what the first run left behind would send them
      // looking for a database problem that is not there.
      await database.execute({ sql: `DELETE FROM ${PROBE_TABLE} WHERE id = ?`, args: ['returning'] });
      const first = await database.execute({
        sql: `INSERT INTO ${PROBE_TABLE} (id, n) VALUES (?, 1)
          ON CONFLICT(id) DO UPDATE SET n = ${PROBE_TABLE}.n + 1
          RETURNING n`,
        args: ['returning'],
      });
      if (Number(first.rows[0]?.n) !== 1) {
        throw new Error(`RETURNING trả ${JSON.stringify(first.rows[0])}, mong đợi n = 1`);
      }
      const second = await database.execute({
        sql: `INSERT INTO ${PROBE_TABLE} (id, n) VALUES (?, 1)
          ON CONFLICT(id) DO UPDATE SET n = ${PROBE_TABLE}.n + 1
          RETURNING n`,
        args: ['returning'],
      });
      if (Number(second.rows[0]?.n) !== 2) {
        throw new Error(`lần xung đột trả ${JSON.stringify(second.rows[0])}, mong đợi n = 2 — bộ đếm sẽ mất lượt`);
      }
    },
  },
  {
    name: 'Partial unique index + ON CONFLICT ... WHERE ... DO NOTHING',
    feature: 'chống trùng sự kiện giữa nhiều instance',
    run: async (database) => {
      await database.execute({
        sql: `CREATE UNIQUE INDEX IF NOT EXISTS ${PROBE_TABLE}_tag
          ON ${PROBE_TABLE}(tag) WHERE tag IS NOT NULL`,
      });
      await database.execute({ sql: `DELETE FROM ${PROBE_TABLE} WHERE tag = 'dup'` });
      const first = await database.execute({
        sql: `INSERT INTO ${PROBE_TABLE} (id, n, tag) VALUES (?, 0, 'dup')
          ON CONFLICT(tag) WHERE tag IS NOT NULL DO NOTHING`,
        args: ['dup-a'],
      });
      const second = await database.execute({
        sql: `INSERT INTO ${PROBE_TABLE} (id, n, tag) VALUES (?, 0, 'dup')
          ON CONFLICT(tag) WHERE tag IS NOT NULL DO NOTHING`,
        args: ['dup-b'],
      });
      if (first.rowsAffected !== 1) {
        throw new Error(`lần chèn đầu báo rowsAffected=${first.rowsAffected}, mong đợi 1`);
      }
      if (second.rowsAffected !== 0) {
        throw new Error(
          `lần chèn trùng báo rowsAffected=${second.rowsAffected}, mong đợi 0 — hai instance sẽ tạo hai sự kiện cho một lần nhìn thấy`,
        );
      }
    },
  },
  {
    name: 'LIMIT -1 OFFSET ?',
    feature: 'các trần lưu trữ (xoá bản ghi cũ nhất)',
    run: async (database) => {
      await database.batch([
        { sql: `INSERT OR REPLACE INTO ${PROBE_TABLE} (id, n) VALUES ('limit-1', 1)` },
        { sql: `INSERT OR REPLACE INTO ${PROBE_TABLE} (id, n) VALUES ('limit-2', 2)` },
        { sql: `INSERT OR REPLACE INTO ${PROBE_TABLE} (id, n) VALUES ('limit-3', 3)` },
      ]);
      const result = await database.execute({
        sql: `SELECT id FROM ${PROBE_TABLE} WHERE id LIKE 'limit-%' ORDER BY id LIMIT -1 OFFSET ?`,
        args: [1],
      });
      // A negative LIMIT means "no limit" in SQLite; three rows minus an offset
      // of one must leave two. Anything else and the ceilings trim nothing.
      if (result.rows.length !== 2) {
        throw new Error(`LIMIT -1 OFFSET 1 trả ${result.rows.length} hàng trên 3, mong đợi 2`);
      }
    },
  },
  {
    name: 'json_extract',
    feature: 'tìm kiếm theo thuộc tính sự kiện',
    run: async (database) => {
      const result = await database.execute({
        sql: "SELECT json_extract(?, '$.track_id') AS value",
        args: ['{"track_id":"track-7"}'],
      });
      if (String(result.rows[0]?.value) !== 'track-7') {
        throw new Error(`json_extract trả ${JSON.stringify(result.rows[0])}, mong đợi track-7`);
      }
    },
  },
  {
    name: 'COLLATE NOCASE',
    feature: 'so khớp loại đối tượng không phân biệt hoa thường',
    run: async (database) => {
      const result = await database.execute({
        sql: "SELECT 1 AS ok WHERE 'Person' = 'person' COLLATE NOCASE",
      });
      if (!result.rows.length) throw new Error('COLLATE NOCASE không khớp; tìm kiếm sẽ bỏ sót sự kiện');
    },
  },
  {
    name: 'batch thấy được câu lệnh ngay trước nó',
    feature: 'ghi cảnh báo và cắt bớt trong cùng một lần',
    run: async (database) => {
      const results = await database.batch([
        { sql: `INSERT OR REPLACE INTO ${PROBE_TABLE} (id, n) VALUES ('batch-1', 7)` },
        { sql: `SELECT n FROM ${PROBE_TABLE} WHERE id = 'batch-1'` },
      ]);
      if (results.length !== 2) throw new Error(`batch trả ${results.length} kết quả, mong đợi 2`);
      if (Number(results[1].rows[0]?.n) !== 7) {
        throw new Error('câu SELECT trong batch không thấy câu INSERT ngay trước nó');
      }
    },
  },
];

export async function runCompatibilityChecks(
  database: DatabaseAdapter,
  checks: readonly CompatibilityCheck[] = SQL_COMPATIBILITY_CHECKS,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    try {
      await check.run(database);
      results.push({ check, ok: true });
    } catch (error) {
      results.push({ check, ok: false, reason: error instanceof Error ? error.message : String(error), error });
    }
  }
  return results;
}

/** Remove what the checks created. Best effort: a leftover probe table is
 * harmless, and failing to drop it must not turn a passing run into a failure. */
export async function dropProbeTable(database: DatabaseAdapter): Promise<boolean> {
  try {
    await database.execute({ sql: `DROP TABLE IF EXISTS ${PROBE_TABLE}` });
    return true;
  } catch {
    return false;
  }
}
