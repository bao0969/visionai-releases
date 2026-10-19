/**
 * Delivers the Wi-Fi monitor's pending alert: a row in the alert history the
 * dashboard already shows, then a Telegram message. The alert stays pending
 * (and is retried by the board's next post) until both have gone through; the
 * history write is an idempotent upsert on the alert id, so a retry never
 * makes a second row.
 */

import type { DatabaseAdapter } from '../db/adapter.ts';
import { insertAlert } from '../alert-history/store.ts';
import { consumeSharedRateLimit } from '../http/shared-rate-limit-store.ts';
import { describeTelegramFailure, sendTelegramAlert, telegramConfigured } from '../notify.ts';
import { claimPendingAlert, settleAlert, type PendingAlert } from './monitor.ts';

/** The budget /api/alerts/notify counts in; Wi-Fi alerts share it. */
const TELEGRAM_KEY = 'telegram-notify';
const TELEGRAM_LIMIT = 20;
const TELEGRAM_WINDOW_MS = 60_000;

export function wifiAlertLabel(alert: PendingAlert) {
  return `Wi‑Fi sensing: có chuyển động khi đang canh gác (board ${alert.deviceId})`;
}

export function wifiAlertTime(at: number) {
  return new Date(at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

export type WifiDeliveryDependencies = Readonly<{
  insertAlert: typeof insertAlert;
  sendTelegramAlert: typeof sendTelegramAlert;
  telegramConfigured: typeof telegramConfigured;
  consumeRateLimit: (key: string, limit: number, windowMs: number) => Promise<{ allowed: boolean }>;
}>;

const defaults: WifiDeliveryDependencies = {
  insertAlert, sendTelegramAlert, telegramConfigured, consumeRateLimit: consumeSharedRateLimit,
};

/** Delivers the oldest pending alert. Returns 'none' when nothing was pending
 * (or another delivery holds it), else whether it went out. */
export async function deliverPendingWifiAlert(
  database: DatabaseAdapter,
  deviceId: string,
  dependencies: WifiDeliveryDependencies = defaults,
): Promise<'none' | 'delivered' | 'pending'> {
  // Claimed under a lease: a second post while Telegram is answering finds nothing to send.
  const claim = await claimPendingAlert(database, deviceId);
  if (!claim) return 'none';
  const { alert, owner } = claim;
  const label = wifiAlertLabel(alert);
  const time = wifiAlertTime(alert.at);
  try {
    // null is the store saying it did not keep the row; that is not delivered.
    const stored = await dependencies.insertAlert({ id: alert.id, label, level: 'warning', time,
      occurredAt: new Date(alert.at).toISOString(), cameraId: `wifi:${alert.deviceId}` });
    if (!stored) throw new Error('alert history did not store the alert');
  } catch {
    await settleAlert(database, alert, 'Chưa ghi được vào lịch sử cảnh báo; sẽ thử lại.', owner);
    return 'pending';
  }
  if (dependencies.telegramConfigured()) {
    if (!(await dependencies.consumeRateLimit(TELEGRAM_KEY, TELEGRAM_LIMIT, TELEGRAM_WINDOW_MS)).allowed) {
      await settleAlert(database, alert, 'Telegram đang bị giới hạn tần suất; sẽ thử lại.', owner);
      return 'pending';
    }
    const result = await dependencies.sendTelegramAlert({ label, level: 'warning', time });
    if (!result.sent) {
      await settleAlert(database, alert, `${describeTelegramFailure(result.reason ?? 'unknown')} Sẽ thử lại.`, owner);
      return 'pending';
    }
  }
  await settleAlert(database, alert, null, owner);
  return 'delivered';
}
