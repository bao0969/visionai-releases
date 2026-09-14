/**
 * Picks which failed-login ledger answers a request: the shared table when the
 * database is reachable, the per-process map when it is not.
 *
 * The distinction is reported, not hidden. A degraded limiter that looks
 * identical to a working one is how a deployment ends up believing it enforces
 * five attempts while actually enforcing five per instance.
 */

import path from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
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

const fallback = createInProcessThrottle();
let databasePromise: Promise<DatabaseAdapter> | undefined;
let warned = false;

function warnDegraded(error: unknown) {
  if (warned) return;
  warned = true;
  // Once per process: a login route that logs on every attempt hands an attacker
  // a way to fill the platform log.
  console.error(
    '[auth] Không dùng được kho chặn đăng nhập dùng chung; tạm chuyển sang bộ đếm trong tiến trình. '
    + 'Trên nhiều instance, ngân sách thử sai sẽ tính riêng cho từng instance.',
    { error: error instanceof Error ? error.message : String(error) },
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

export async function loginLockoutSeconds(address: string, now = Date.now()) {
  try {
    return await lockedForSeconds(await sharedDatabase(), address, now);
  } catch (error) {
    warnDegraded(error);
    return fallback.lockedForSeconds(address, now);
  }
}

export async function recordLoginFailure(address: string, now = Date.now()): Promise<ThrottleAnswer> {
  try {
    const outcome = await recordFailure(await sharedDatabase(), address, now);
    return { ...outcome, scope: 'shared' };
  } catch (error) {
    warnDegraded(error);
    // Counted in both ledgers is not a risk: the fallback only ever answers while
    // the shared one is unreachable, and over-counting locks an attacker sooner,
    // never a legitimate user later.
    return { ...fallback.recordFailure(address, now), scope: 'in-process' };
  }
}

export async function clearLoginFailures(address: string, now = Date.now()) {
  fallback.clearFailures(address);
  try {
    await clearFailures(await sharedDatabase(), address, now);
  } catch (error) {
    // A successful login must not fail because the ledger could not be tidied.
    warnDegraded(error);
  }
}

/** Test-only lifecycle hook; production keeps one lazy connection per process. */
export function closeLoginThrottleStoreForTests() {
  void databasePromise?.then((database) => database.close()).catch(() => undefined);
  databasePromise = undefined;
  warned = false;
}
