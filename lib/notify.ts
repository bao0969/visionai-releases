import { redactedErrorMessage } from './redact.ts';

export type TelegramAlertPayload = {
  label: string;
  level: 'warning' | 'danger';
  time: string;
  image?: string;
  /** Who did it, as lib/ai/person-identity.ts describes them; absent when unknown. */
  person?: string;
  camera?: string;
};

const TELEGRAM_API = 'https://api.telegram.org';
// Generous enough for a slow mobile network on the guard's phone, bounded so a
// stalled Telegram edge never chains into the request that triggered it.
const TELEGRAM_TIMEOUT_MS = 8_000;

export function telegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

/** Kept separate from the network call so the exact text sent to an operator
 * can be unit tested without mocking fetch. */
export function buildTelegramCaption(payload: Pick<TelegramAlertPayload, 'label' | 'level' | 'time' | 'person' | 'camera'>) {
  const marker = payload.level === 'danger' ? '🚨 NGUY HIỂM' : '⚠️ Cảnh báo';
  if (!payload.person && !payload.camera) return `${marker}: ${payload.label}\n${payload.time}`;
  return [
    `${marker}: ${payload.label}`,
    payload.person ? `Người: ${payload.person}` : null,
    payload.camera ? `Camera: ${payload.camera}` : null,
    `Thời gian: ${payload.time}`,
  ].filter(Boolean).join('\n');
}

/** The same text for every channel. */
export const buildAlertText = buildTelegramCaption;

function imageToBytes(image: string): Uint8Array<ArrayBuffer> | null {
  const match = /^data:image\/(?:jpeg|png|webp);base64,([a-zA-Z0-9+/=]+)$/.exec(image);
  if (!match) return null;
  try {
    const decoded = Buffer.from(match[1], 'base64');
    const copy = new Uint8Array(new ArrayBuffer(decoded.byteLength));
    copy.set(decoded);
    return copy;
  } catch {
    return null;
  }
}

/**
 * What went wrong, said in terms that are safe to publish.
 *
 * The bot token is a path segment of the URL these requests go to, so the
 * message of a failed fetch is not something that can be forwarded: this
 * endpoint's result is returned to the browser by app/api/alerts/notify. But a
 * blanket "lỗi mạng" is not good enough either, because the operator has to know
 * whether to check their connection, their configuration, or nothing at all.
 *
 * So the error is classified into a fixed set, and only the class travels. The
 * detail stays server-side, redacted even there — a platform log is not a
 * reasonable place to keep a working credential.
 */
export type TelegramFailureReason =
  | 'not-configured'
  | 'timeout'
  | 'network'
  | 'rejected'
  | 'invalid-image'
  | 'unknown';

const REASON_TEXT: Record<TelegramFailureReason, string> = {
  'not-configured': 'Chưa cấu hình Telegram trên máy chủ.',
  timeout: 'Telegram không phản hồi kịp thời.',
  network: 'Không kết nối được tới Telegram.',
  rejected: 'Telegram từ chối cảnh báo. Kiểm tra lại token bot và chat id.',
  'invalid-image': 'Ảnh bằng chứng không hợp lệ nên không gửi kèm được.',
  unknown: 'Không gửi được cảnh báo qua Telegram.',
};

/** Thrown internally so an HTTP rejection is classified rather than matched on
 * its message text later. */
class TelegramRejection extends Error {
  readonly status: number;
  constructor(status: number, operation: string) {
    super(`Telegram trả về ${status} cho ${operation}.`);
    this.name = 'TelegramRejection';
    this.status = status;
  }
}

export function classifyTelegramFailure(error: unknown): TelegramFailureReason {
  if (error instanceof TelegramRejection) return 'rejected';
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    if (error.name === 'TypeError') return 'network';
  }
  return 'unknown';
}

export function describeTelegramFailure(reason: TelegramFailureReason) {
  return REASON_TEXT[reason];
}

/** Server-side only, and redacted even here: the platform log is not a place to
 * keep a working bot token. Never returned to a caller. */
function logTelegramFailure(reason: TelegramFailureReason, error: unknown, token: string | undefined) {
  console.error('[notify] không gửi được cảnh báo Telegram.', {
    reason,
    detail: redactedErrorMessage(error, 'không có chi tiết', [token]),
  });
}

/** Fire-and-forget from the caller's perspective: any failure here must never
 * surface as a broken monitoring session, so every path returns a result
 * object instead of throwing. */
export async function sendTelegramAlert(
  payload: TelegramAlertPayload,
): Promise<{ sent: boolean; reason?: TelegramFailureReason; detail?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    return { sent: false, reason: 'not-configured', detail: describeTelegramFailure('not-configured') };
  }

  const caption = buildTelegramCaption(payload);
  const bytes = payload.image ? imageToBytes(payload.image) : null;
  // An image that was supplied but could not be decoded is worth saying out
  // loud; the alert itself still goes, as text.
  const imageRejected = Boolean(payload.image) && bytes === null;

  try {
    if (bytes) {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('caption', caption);
      form.append('photo', new Blob([bytes], { type: 'image/jpeg' }), 'evidence.jpg');
      const response = await fetch(`${TELEGRAM_API}/bot${token}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      });
      if (!response.ok) throw new TelegramRejection(response.status, 'sendPhoto');
      return { sent: true };
    }

    const response = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: caption }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    if (!response.ok) throw new TelegramRejection(response.status, 'sendMessage');
    return imageRejected
      ? { sent: true, reason: 'invalid-image', detail: describeTelegramFailure('invalid-image') }
      : { sent: true };
  } catch (error) {
    const reason = classifyTelegramFailure(error);
    logTelegramFailure(reason, error, token);
    // Only the class crosses to the browser. Nothing derived from the failed
    // request's own text goes with it.
    return { sent: false, reason, detail: describeTelegramFailure(reason) };
  }
}
