/**
 * A fixed-window request counter that every server instance shares.
 *
 * A limit kept in module scope is enforced per serverless instance, so a caller
 * spread across a warm pool gets the budget once per instance. The count lives
 * in the deployment's database instead, and the increment, the window reset and
 * the read-back are one statement, so two instances counting in the same
 * millisecond cannot both see the old value (the login throttle does the same).
 */

type Row = Record<string, unknown>;
type Statement = { sql: string; args?: readonly (string | number | null)[] };

/** The slice of DatabaseAdapter this needs, so tests can pass a fake. */
export type RateLimitDatabase = {
  execute(statement: Statement): Promise<{ rows: Row[]; rowsAffected: number }>;
};

export const RATE_LIMIT_SCHEMA = `CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
)`;

export type RateLimitOutcome = Readonly<{ allowed: boolean; count: number }>;

function readNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return 0;
}

export async function ensureRateLimitSchema(database: RateLimitDatabase) {
  await database.execute({ sql: RATE_LIMIT_SCHEMA });
}

/** Count one request under `key` and say whether it is within `limit` per
 * `windowMs`. A window older than `windowMs` restarts at this request. */
export async function consumeRateLimit(
  database: RateLimitDatabase,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<RateLimitOutcome> {
  const expired = now - windowMs;
  // SET expressions read the row as it was before this update, so both CASEs
  // test the old window.
  const result = await database.execute({
    sql: `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN rate_limits.window_start <= ? THEN 1 ELSE rate_limits.count + 1 END,
        window_start = CASE WHEN rate_limits.window_start <= ? THEN ? ELSE rate_limits.window_start END
      RETURNING count`,
    args: [key, now, expired, expired, now],
  });
  const count = readNumber(result.rows[0]?.count) || 1;
  return { allowed: count <= limit, count };
}

/** The per-process counter, for when the shared table cannot be reached. */
export function createInProcessRateLimit() {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    consume(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitOutcome {
      const current = windows.get(key);
      const next = !current || now - current.start >= windowMs
        ? { start: now, count: 1 }
        : { start: current.start, count: current.count + 1 };
      windows.set(key, next);
      return { allowed: next.count <= limit, count: next.count };
    },
  };
}
