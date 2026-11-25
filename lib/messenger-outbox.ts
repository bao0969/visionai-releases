import { createDatabaseAdapter, type DatabaseAdapter } from './db/adapter.ts';
import { claimSharedDelivery, consumeSharedRateLimit, settleSharedDelivery } from './http/shared-rate-limit-store.ts';
import { ALERT_NOTIFICATION_LIMIT, ALERT_NOTIFICATION_WINDOW_MS, type AlertNotificationResult, type AlertNotifier } from './alert-notification.ts';

type Alert = Parameters<AlertNotifier['send']>[0];
type RetryReason = 'network' | 'timeout' | 'rate-limited' | 'window-closed';
const LIFETIME = 12 * 60 * 60_000;
const WINDOW_RECHECK = 2 * 60_000;
const RETRY_DELAYS = [15_000, 30_000, 60_000, 120_000, 300_000];
const MAX_PAYLOAD_BYTES = 24 * 1024 * 1024;
const EXPIRED = 'Đã hết thời gian tự gửi lại. Ảnh vẫn có trong lịch sử cảnh báo.';

export type MessengerOutboxStatus = { id: string; sent: boolean; queued: boolean; error: string | null };

let store: Promise<DatabaseAdapter> | undefined;
let running: Promise<void> | undefined;

function database() {
  const filename = process.env.VISIONAI_AUTH_DB;
  if (!filename) throw new Error('Desktop notification store is unavailable');
  return store ??= (async () => {
    const db = createDatabaseAdapter({ localFilename: filename, environment: {} });
    try {
      await db.execute({ sql: `CREATE TABLE IF NOT EXISTS messenger_outbox (
        id TEXT NOT NULL, recipient TEXT NOT NULL, payload TEXT, state TEXT NOT NULL, detail TEXT,
        expires_at INTEGER NOT NULL, next_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (recipient, id)
      )` });
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  })().catch((error) => {
    store = undefined;
    throw error;
  });
}

export function messengerRetryReason(result: AlertNotificationResult): RetryReason | null {
  const { reason } = result;
  return !result.sent && (reason === 'network' || reason === 'timeout' || reason === 'rate-limited' || reason === 'window-closed')
    ? reason : null;
}

function retryDelay(reason: RetryReason, attempts: number) {
  if (reason === 'window-closed') return WINDOW_RECHECK;
  if (reason === 'rate-limited') return Math.max(60_000, RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)]);
  return RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)];
}

function message(reason: RetryReason) {
  if (reason === 'window-closed') return 'Messenger đã hết cửa sổ 24 giờ. Hãy nhắn Page một tin để VisionAI tự gửi lại.';
  return 'Messenger hoặc kết nối đang gián đoạn. VisionAI đang chờ để tự gửi lại.';
}

async function expire(db: DatabaseAdapter, now: number) {
  await db.batch([
    { sql: 'DELETE FROM messenger_outbox WHERE expires_at < ?', args: [now - LIFETIME] },
    { sql: "UPDATE messenger_outbox SET state = 'failed', payload = NULL, detail = ? WHERE state = 'queued' AND expires_at <= ?", args: [EXPIRED, now] },
  ]);
}

function status(row: Record<string, unknown>): MessengerOutboxStatus {
  return { id: String(row.id), sent: row.state === 'sent', queued: row.state === 'queued', error: typeof row.detail === 'string' ? row.detail : null };
}

export async function messengerOutboxStatus(recipient: string, id: string) {
  const db = await database();
  await expire(db, Date.now());
  const row = (await db.execute({
    sql: 'SELECT id, state, detail FROM messenger_outbox WHERE recipient = ? AND id = ?', args: [recipient, id],
  })).rows[0];
  return row ? status(row) : null;
}

export async function enqueueMessengerAlert(recipient: string, id: string, payload: Alert, reason: RetryReason, now = Date.now()) {
  const db = await database();
  await expire(db, now);
  const json = JSON.stringify(payload);
  // Bound the size and number of queued images even with malformed or unusually large inputs.
  const result = await db.execute({
    sql: `INSERT OR IGNORE INTO messenger_outbox
      (id, recipient, payload, state, detail, expires_at, next_at)
      SELECT ?, ?, ?, 'queued', ?, ?, ?
      WHERE (SELECT COUNT(*) FROM messenger_outbox WHERE state = 'queued') < 60
      AND (SELECT COALESCE(SUM(length(CAST(payload AS BLOB))), 0) FROM messenger_outbox WHERE state = 'queued') + ? <= ?`,
    args: [id, recipient, json, message(reason), now + LIFETIME, now + retryDelay(reason, 0), Buffer.byteLength(json), MAX_PAYLOAD_BYTES],
  });
  return result.rowsAffected > 0 ? message(reason) : null;
}

async function drain(recipient: string, send: AlertNotifier['send'], now: number) {
  const db = await database();
  await expire(db, now);
  const due = (await db.execute({
    sql: `SELECT id, payload, attempts FROM messenger_outbox
      WHERE recipient = ? AND state = 'queued' AND next_at <= ? ORDER BY next_at, id LIMIT 3`,
    args: [recipient, now],
  })).rows;
  for (const row of due) {
    if (!(await consumeSharedRateLimit('messenger-notify', ALERT_NOTIFICATION_LIMIT, ALERT_NOTIFICATION_WINDOW_MS, now)).allowed) break;
    const id = String(row.id);
    const key = `messenger:${id}`;
    const claim = await claimSharedDelivery(key, now);
    if (claim.outcome === 'in-progress') continue;
    const result: AlertNotificationResult = claim.outcome === 'already-sent'
      ? { sent: true }
      : await send(JSON.parse(String(row.payload)) as Alert);
    if (result.sent) await settleSharedDelivery(key, claim, true);
    const reason = messengerRetryReason(result);
    if (reason) {
      const attempts = Number(row.attempts) + 1;
      const nextAt = now + retryDelay(reason, attempts);
      await db.execute({
        sql: 'UPDATE messenger_outbox SET attempts = ?, next_at = ?, detail = ? WHERE recipient = ? AND id = ?',
        args: [attempts, nextAt, message(reason), recipient, id],
      });
      if (reason === 'window-closed' || reason === 'rate-limited') {
        await db.execute({
          sql: "UPDATE messenger_outbox SET next_at = ? WHERE recipient = ? AND state = 'queued' AND next_at < ?",
          args: [nextAt, recipient, nextAt],
        });
      }
    } else {
      await db.execute({
        sql: 'UPDATE messenger_outbox SET state = ?, detail = ?, payload = NULL WHERE recipient = ? AND id = ?',
        args: [result.sent ? 'sent' : 'failed', result.detail ?? null, recipient, id],
      });
    }
    if (!result.sent) await settleSharedDelivery(key, claim, false);
    if (reason === 'window-closed' || reason === 'rate-limited') break;
  }
}

export async function retryMessengerOutbox(recipient: string, send: AlertNotifier['send'], now = Date.now()) {
  running ??= drain(recipient, send, now).finally(() => { running = undefined; });
  await running;
  const db = await database();
  const { rows } = await db.execute({
    sql: 'SELECT id, state, detail FROM messenger_outbox WHERE recipient = ? ORDER BY expires_at DESC LIMIT 120',
    args: [recipient],
  });
  return rows.map(status);
}

export async function closeMessengerOutboxForTests() {
  const current = store;
  store = undefined;
  if (current) (await current).close();
}
