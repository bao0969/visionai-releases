/**
 * Picks which failed-login ledger answers a request, and refuses to downgrade
 * quietly.
 *
 * The shared table is the only ledger that enforces the attempt budget when more
 * than one server is running. The per-process map does not: it enforces the
 * budget per instance, which against a warm pool is no budget at all.
 *
 * So the fallback is a development convenience, not a production degradation
 * path. In production an unreachable ledger is a failure the login route reports
 * as such — the same call the database adapter already makes, for the same
 * reason: a control that silently stops controlling is worse than one that
 * visibly stops working, and this deployment cannot serve anything useful
 * without its database anyway.
 */

import path from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import { loginThrottleKey } from './login-address.ts';
import {
  clearFailures,
  createInProcessThrottle,
  ensureLoginThrottleSchema,
  lockedForSeconds,
  recordFailure,
  type FailureOutcome,
} from './login-throttle.ts';

export type ThrottleScope = 'shared' | 'in-process';
export type ThrottleAnswer = FailureOutcome & { scope: ThrottleScope };

export type ThrottleEnvironment = Readonly<{
  NODE_ENV?: string;
  VERCEL?: string;
}>;

/** Thrown when the shared ledger cannot be reached and this deployment is not
 * allowed to count attempts per process. The login route answers 503: refusing
 * every attempt is the safe direction when the thing that limits attempts is
 * the thing that is broken. */
export class LoginThrottleUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LoginThrottleUnavailableError';
  }
}

/**
 * Per-process counting is allowed only away from production.
 *
 * A developer running one server gets exactly the protection the shared table
 * would have given, and gets it without standing up a database. A deployment
 * gets no such assumption: VERCEL is set, or NODE_ENV says production, and the
 * answer is no.
 */
export function inProcessThrottleAllowed(environment: ThrottleEnvironment = process.env): boolean {
  return environment.VERCEL !== '1' && environment.NODE_ENV !== 'production';
}

const fallback = createInProcessThrottle();
let databasePromise: Promise<DatabaseAdapter> | undefined;
let warned = false;

function warnDegraded(error: unknown) {
  if (warned) return;
  warned = true;
  // Once per process: a login route that logs on every attempt hands an attacker
  // a way to fill the platform log.
  console.warn(
    '[auth] Không dùng được kho chặn đăng nhập dùng chung; đang đếm trong tiến trình. '
    + 'Chỉ chấp nhận được khi chạy một tiến trình duy nhất lúc phát triển.',
    { error: error instanceof Error ? error.message : String(error) },
  );
}

/** One place decides what an unreachable ledger means, so the three entry points
 * cannot drift apart on the question that matters. */
function refuseOrDegrade(error: unknown, environment: ThrottleEnvironment = process.env) {
  if (inProcessThrottleAllowed(environment)) {
    warnDegraded(error);
    return;
  }
  console.error('[auth] Kho chặn đăng nhập dùng chung không sẵn sàng; từ chối đăng nhập.', {
    error: error instanceof Error ? error.message : String(error),
  });
  throw new LoginThrottleUnavailableError(
    'Không kiểm tra được số lần đăng nhập sai vì kho dữ liệu dùng chung chưa sẵn sàng. '
    + 'Kiểm tra cấu hình TURSO_DATABASE_URL và TURSO_AUTH_TOKEN của bản triển khai.',
    { cause: error },
  );
}

async function sharedDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_AUTH_DB
      || process.env.VISIONAI_ALERT_HISTORY_DB
      || path.join(process.cwd(), 'data', 'alert-history.db');
    const database = createDatabaseAdapter({ localFilename: filename });
    await ensureLoginThrottleSchema(database);
    return database;
  })();
  // Never cache a rejection: one transient outage would otherwise pin this
  // instance to the degraded limiter until the platform recycled it.
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

// Every entry point counts by loginThrottleKey, in both ledgers: an IPv6 /64 is
// one budget (lib/auth/login-address.ts), and a lookup, a failure and a clear
// for the same client must all land on the same row.
export async function loginLockoutSeconds(address: string, now = Date.now()) {
  const key = loginThrottleKey(address);
  try {
    return await lockedForSeconds(await sharedDatabase(), key, now);
  } catch (error) {
    refuseOrDegrade(error);
    return fallback.lockedForSeconds(key, now);
  }
}

export async function recordLoginFailure(address: string, now = Date.now()): Promise<ThrottleAnswer> {
  const key = loginThrottleKey(address);
  try {
    const outcome = await recordFailure(await sharedDatabase(), key, now);
    return { ...outcome, scope: 'shared' };
  } catch (error) {
    // A failure that cannot be counted must not be answered with "wrong
    // password, four tries left": that sentence is a promise the server can no
    // longer keep, and repeating it is unlimited guessing.
    refuseOrDegrade(error);
    // Counted in both ledgers is not a risk: the fallback only ever answers while
    // the shared one is unreachable, and over-counting locks an attacker sooner,
    // never a legitimate user later.
    return { ...fallback.recordFailure(key, now), scope: 'in-process' };
  }
}

export async function clearLoginFailures(address: string, now = Date.now()) {
  const key = loginThrottleKey(address);
  fallback.clearFailures(key);
  try {
    await clearFailures(await sharedDatabase(), key, now);
  } catch (error) {
    // Best-effort on purpose, and not a downgrade: clearing is not a control.
    // The password was correct, so refusing the session here would lock out the
    // one person who proved they should be let in, and the only cost of leaving
    // the rows behind is that they expire on their own.
    warnDegraded(error);
  }
}

/** Test-only lifecycle hook; production keeps one lazy connection per process. */
export function closeLoginThrottleStoreForTests() {
  void databasePromise?.then((database) => database.close()).catch(() => undefined);
  databasePromise = undefined;
  warned = false;
}
