/**
 * Failed-login accounting that survives having more than one server.
 *
 * The lockout used to live in a `Map` inside the login route's module scope. On
 * a single long-lived process that works. On Vercel it does not: every lambda
 * instance holds its own map, so an attacker gets MAX_FAILED_ATTEMPTS per
 * instance — spraying across a warm pool multiplies the budget by however many
 * instances the platform decided to run — and a cold start forgets an active
 * lockout entirely. The one number the limiter exists to enforce was the one
 * thing it could not enforce.
 *
 * The ledger moves into the same database the rest of the deployment already
 * uses. Counting is done by the database, not by read-then-write in the route:
 * two failures arriving at two instances in the same millisecond must not both
 * read four and both write five.
 */

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MILLISECONDS = 5 * 60 * 1000;

type Row = Record<string, unknown>;
type Statement = { sql: string; args?: readonly (string | number | null)[] };

/** Just the slice of DatabaseAdapter this needs, so tests can pass a fake and
 * the module never imports a driver. */
export type ThrottleDatabase = {
  execute(statement: Statement): Promise<{ rows: Row[]; rowsAffected: number }>;
};

export type FailureOutcome = {
  /** Attempts remaining before the address is locked. 0 means it just locked. */
  attemptsLeft: number;
  lockedForSeconds: number;
  /** Which attempt in the current window this was. Above MAX_FAILED_ATTEMPTS it
   * is over budget: the login route counts an attempt before checking the
   * password, so concurrent requests cannot all be checked first. */
  attempt: number;
};

export const LOGIN_THROTTLE_SCHEMA = `CREATE TABLE IF NOT EXISTS login_attempts (
  address TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER,
  last_failure_at INTEGER NOT NULL
)`;

function secondsUntil(deadline: number, now: number) {
  return deadline > now ? Math.ceil((deadline - now) / 1000) : 0;
}

function readNumber(value: unknown): number {
  // libSQL can hand back a bigint for an INTEGER column; better-sqlite3 returns
  // a number. Neither is worth trusting blindly.
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return 0;
}

export async function ensureLoginThrottleSchema(database: ThrottleDatabase) {
  await database.execute({ sql: LOGIN_THROTTLE_SCHEMA });
}

/** Seconds the address must wait, or 0. Expired rows are left for
 * `recordFailure` to overwrite rather than deleted on the read path, which keeps
 * a successful login from paying for a write. */
export async function lockedForSeconds(
  database: ThrottleDatabase,
  address: string,
  now = Date.now(),
): Promise<number> {
  const result = await database.execute({
    sql: 'SELECT locked_until FROM login_attempts WHERE address = ? AND locked_until > ?',
    args: [address, now],
  });
  const lockedUntil = result.rows[0]?.locked_until;
  return lockedUntil === undefined || lockedUntil === null ? 0 : secondsUntil(readNumber(lockedUntil), now);
}

/**
 * Count one failure and return what the caller should tell the user.
 *
 * The increment, the window reset and the lock decision are one statement so the
 * database resolves concurrent failures for the same address. Doing this as
 * SELECT-then-UPDATE in application code loses increments exactly when it
 * matters: a burst from one attacker.
 */
export async function recordFailure(
  database: ThrottleDatabase,
  address: string,
  now = Date.now(),
): Promise<FailureOutcome> {
  const windowStart = now - LOCKOUT_MILLISECONDS;
  const lockedUntil = now + LOCKOUT_MILLISECONDS;
  // `nextFailures` is spelled out twice because SQLite cannot refer to a column
  // it is assigning in the same SET list.
  const nextFailures = 'CASE WHEN login_attempts.last_failure_at < ? THEN 1 ELSE login_attempts.failures + 1 END';
  const result = await database.execute({
    sql: `INSERT INTO login_attempts (address, failures, locked_until, last_failure_at)
      VALUES (?, 1, NULL, ?)
      ON CONFLICT(address) DO UPDATE SET
        failures = ${nextFailures},
        last_failure_at = ?,
        locked_until = CASE WHEN (${nextFailures}) >= ? THEN ? ELSE NULL END
      RETURNING failures, locked_until`,
    args: [address, now, windowStart, now, windowStart, MAX_FAILED_ATTEMPTS, lockedUntil],
  });

  const row = result.rows[0];
  const failures = row ? readNumber(row.failures) : 1;
  const lock = row?.locked_until;
  return {
    attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - failures),
    lockedForSeconds: lock === undefined || lock === null ? 0 : secondsUntil(readNumber(lock), now),
    attempt: failures,
  };
}

/** Forget an address after it authenticates, and drop rows whose window has
 * closed so the table cannot grow without bound. */
export async function clearFailures(
  database: ThrottleDatabase,
  address: string,
  now = Date.now(),
) {
  await database.execute({ sql: 'DELETE FROM login_attempts WHERE address = ?', args: [address] });
  await database.execute({
    sql: 'DELETE FROM login_attempts WHERE last_failure_at < ? AND (locked_until IS NULL OR locked_until <= ?)',
    args: [now - LOCKOUT_MILLISECONDS, now],
  });
}

/** Bounded so a spray across forged addresses cannot grow the map without end.
 * Only the in-process fallback needs this; the shared table is pruned by
 * `clearFailures`. */
export const MAX_TRACKED_ADDRESSES = 2_000;

export type InProcessThrottle = {
  lockedForSeconds(address: string, now?: number): number;
  recordFailure(address: string, now?: number): FailureOutcome;
  clearFailures(address: string): void;
};

/**
 * The per-process limiter, kept as a fallback for when the shared store cannot
 * be reached.
 *
 * This is what the route used to do for everything, and its weakness is
 * unchanged: with several instances the budget is per instance. It stays because
 * the alternative on a database outage is no throttling at all, which is worse —
 * but the caller must report which one answered rather than let a degraded
 * limiter pass for a distributed one.
 */
export function createInProcessThrottle(): InProcessThrottle {
  const attempts = new Map<string, { failures: number; lockedUntil: number; lastFailureAt: number }>();

  return {
    lockedForSeconds(address, now = Date.now()) {
      const record = attempts.get(address);
      if (!record) return 0;
      if (record.lockedUntil > now) return secondsUntil(record.lockedUntil, now);
      if (now - record.lastFailureAt >= LOCKOUT_MILLISECONDS) attempts.delete(address);
      return 0;
    },
    recordFailure(address, now = Date.now()) {
      const previous = attempts.get(address);
      const withinWindow = previous && now - previous.lastFailureAt < LOCKOUT_MILLISECONDS;
      const failures = withinWindow ? previous.failures + 1 : 1;
      const lockedUntil = failures >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MILLISECONDS : 0;
      if (!attempts.has(address) && attempts.size >= MAX_TRACKED_ADDRESSES) {
        const oldest = attempts.keys().next().value;
        if (oldest !== undefined) attempts.delete(oldest);
      }
      // Re-inserted rather than mutated so the Map's insertion order stays a
      // usable recency order for the eviction above.
      attempts.delete(address);
      attempts.set(address, { failures, lockedUntil, lastFailureAt: now });
      return {
        attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - failures),
        lockedForSeconds: lockedUntil ? secondsUntil(lockedUntil, now) : 0,
        attempt: failures,
      };
    },
    clearFailures(address) {
      attempts.delete(address);
    },
  };
}
