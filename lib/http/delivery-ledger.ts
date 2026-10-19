/**
 * At-most-once bookkeeping for outbound notifications, shared by every server
 * instance.
 *
 * The browser retries a notification with the same Idempotency-Key when it
 * does not see the answer (a dropped response, a timeout). The notify route used
 * to ignore the key, so a Telegram message that had gone out was sent again.
 * Now a request first claims its key: one claim wins, a key already sent answers
 * "sent" without sending, and a failed send releases the claim so a retry may
 * try again. A claim left by a request that died mid-send expires after
 * CLAIM_TTL_MS, so it cannot block the alert forever.
 *
 * This bounds duplicates; it does not make Telegram exactly-once. A send that
 * succeeded at Telegram but whose instance died before recording it can still
 * be repeated once the claim expires.
 */

type Row = Record<string, unknown>;
type Statement = { sql: string; args?: readonly (string | number | null)[] };

export type DeliveryLedgerDatabase = {
  execute(statement: Statement): Promise<{ rows: Row[]; rowsAffected: number }>;
};

export const DELIVERY_LEDGER_SCHEMA = `CREATE TABLE IF NOT EXISTS notification_deliveries (
  key TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

/** A claim older than this belongs to a request that is no longer running. */
export const CLAIM_TTL_MS = 60_000;
/** Sent keys are remembered this long: longer than any browser retry budget. */
export const SENT_RETENTION_MS = 24 * 60 * 60_000;

export type ClaimOutcome = 'claimed' | 'already-sent' | 'in-progress';

export async function ensureDeliveryLedgerSchema(database: DeliveryLedgerDatabase) {
  await database.execute({ sql: DELIVERY_LEDGER_SCHEMA });
}

export async function claimDelivery(database: DeliveryLedgerDatabase, key: string, now = Date.now()): Promise<ClaimOutcome> {
  // One statement: insert a new claim, or take over one whose sender is gone.
  const claimed = await database.execute({
    sql: `INSERT INTO notification_deliveries (key, state, updated_at) VALUES (?, 'sending', ?)
      ON CONFLICT(key) DO UPDATE SET state = 'sending', updated_at = excluded.updated_at
        WHERE notification_deliveries.state = 'sending' AND notification_deliveries.updated_at < ?`,
    args: [key, now, now - CLAIM_TTL_MS],
  });
  if (claimed.rowsAffected > 0) return 'claimed';
  const row = (await database.execute({ sql: 'SELECT state FROM notification_deliveries WHERE key = ?', args: [key] })).rows[0];
  return row?.state === 'sent' ? 'already-sent' : 'in-progress';
}

/** Records the outcome: a sent key is kept, a failed one released for a retry. */
export async function settleDelivery(database: DeliveryLedgerDatabase, key: string, sent: boolean, now = Date.now()) {
  await database.execute(sent
    ? { sql: "UPDATE notification_deliveries SET state = 'sent', updated_at = ? WHERE key = ?", args: [now, key] }
    : { sql: "DELETE FROM notification_deliveries WHERE key = ? AND state = 'sending'", args: [key] });
  await database.execute({ sql: 'DELETE FROM notification_deliveries WHERE updated_at < ?', args: [now - SENT_RETENTION_MS] });
}

/** The per-process ledger, for when the shared table cannot be reached. */
export function createInProcessDeliveryLedger() {
  const entries = new Map<string, { state: 'sending' | 'sent'; updatedAt: number }>();
  return {
    claim(key: string, now = Date.now()): ClaimOutcome {
      const entry = entries.get(key);
      if (entry?.state === 'sent') return 'already-sent';
      if (entry && now - entry.updatedAt < CLAIM_TTL_MS) return 'in-progress';
      if (entries.size >= 2_000) entries.delete(entries.keys().next().value as string);
      entries.set(key, { state: 'sending', updatedAt: now });
      return 'claimed';
    },
    settle(key: string, sent: boolean, now = Date.now()) {
      if (sent) entries.set(key, { state: 'sent', updatedAt: now });
      else entries.delete(key);
    },
  };
}
