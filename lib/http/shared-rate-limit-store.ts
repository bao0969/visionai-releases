/**
 * Where shared rate limits are counted: the deployment's database, the same one
 * the login throttle uses.
 *
 * Unlike the login throttle, an unreachable table does not refuse the request.
 * The limits counted here protect an outside service from being flooded (the
 * operator's Telegram bot), and the request they guard is a confirmed alert:
 * dropping it because the counter is down would trade a spam risk for a missed
 * alarm. The fallback is the per-process limit these routes used before, so the
 * control is never weaker than it was.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import {
  consumeRateLimit,
  createInProcessRateLimit,
  ensureRateLimitSchema,
  type RateLimitOutcome,
} from './shared-rate-limit.ts';
import {
  claimDelivery,
  createInProcessDeliveryLedger,
  ensureDeliveryLedgerSchema,
  settleDelivery,
  type ClaimOutcome,
} from './delivery-ledger.ts';

export type SharedRateLimitAnswer = RateLimitOutcome & { scope: 'shared' | 'in-process' };
export type SharedDeliveryClaim = { outcome: ClaimOutcome; owner: string; scope: 'shared' | 'in-process' };

const fallback = createInProcessRateLimit();
const fallbackLedger = createInProcessDeliveryLedger();
let databasePromise: Promise<DatabaseAdapter> | undefined;
let warned = false;

async function sharedDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_AUTH_DB
      || process.env.VISIONAI_ALERT_HISTORY_DB
      || path.join(process.cwd(), 'data', 'alert-history.db');
    const database = createDatabaseAdapter({ localFilename: filename });
    await ensureRateLimitSchema(database);
    await ensureDeliveryLedgerSchema(database);
    return database;
  })();
  // Never cache a rejection: one outage would otherwise pin this instance to the
  // per-process limit until the platform recycled it.
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

export async function consumeSharedRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<SharedRateLimitAnswer> {
  try {
    return { ...await consumeRateLimit(await sharedDatabase(), key, limit, windowMs, now), scope: 'shared' };
  } catch (error) {
    if (!warned) {
      warned = true;
      // Once per process, so a flood cannot fill the platform log.
      console.warn('[rate-limit] Kho đếm dùng chung không sẵn sàng; đang giới hạn theo từng tiến trình.', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { ...fallback.consume(key, limit, windowMs, now), scope: 'in-process' };
  }
}

/** Claims an outbound notification's idempotency key (lib/http/delivery-ledger.ts).
 * Like the limit above, an unreachable table falls back to this process. */
export async function claimSharedDelivery(key: string, now = Date.now()): Promise<SharedDeliveryClaim> {
  const owner = randomUUID();
  try {
    return { outcome: await claimDelivery(await sharedDatabase(), key, owner, now), owner, scope: 'shared' };
  } catch {
    return { outcome: fallbackLedger.claim(key, owner, now), owner, scope: 'in-process' };
  }
}

export async function settleSharedDelivery(key: string, claim: SharedDeliveryClaim, sent: boolean, now = Date.now()) {
  if (claim.outcome !== 'claimed') return;
  if (claim.scope === 'in-process') {
    fallbackLedger.settle(key, claim.owner, sent, now);
    return;
  }
  try {
    await settleDelivery(await sharedDatabase(), key, claim.owner, sent, now);
  } catch {
    // A shared claim is never settled against another backend or owner's claim.
    // If recording fails, it expires on its own as before.
  }
}

/** Test-only lifecycle hook; production keeps one lazy connection per process. */
export function closeSharedRateLimitStoreForTests() {
  void databasePromise?.then((database) => database.close()).catch(() => undefined);
  databasePromise = undefined;
  warned = false;
}
