import { redactedErrorMessage } from './redact.ts';

export type TelegramAlertPayload = {
  label: string;
  level: 'warning' | 'danger';
  time: string;
  image?: string;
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
export function buildTelegramCaption(payload: Pick<TelegramAlertPayload, 'label' | 'level' | 'time'>) {
  const marker = payload.level === 'danger' ? '🚨 NGUY HIỂM' : '⚠️ Cảnh báo';
  return `${marker}: ${payload.label}\n${payload.time}`;
}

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

/** Fire-and-forget from the caller's perspective: any failure here must never
 * surface as a broken monitoring session, so every path returns a result
 * object instead of throwing. */
export async function sendTelegramAlert(payload: TelegramAlertPayload): Promise<{ sent: boolean; reason?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { sent: false, reason: 'not-configured' };

  const caption = buildTelegramCaption(payload);
  const bytes = payload.image ? imageToBytes(payload.image) : null;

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
      if (!response.ok) throw new Error(`Telegram trả về ${response.status} cho sendPhoto.`);
      return { sent: true };
    }

    const response = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: caption }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Telegram trả về ${response.status} cho sendMessage.`);
    return { sent: true };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    // `reason` is returned to the browser by app/api/alerts/notify. The bot token
    // is a path segment of the URL this fetch just failed on, so the raw message
    // cannot be passed through.
    return {
      sent: false,
      reason: timedOut
        ? 'Telegram không phản hồi kịp thời.'
        : redactedErrorMessage(error, 'lỗi mạng', [token]),
    };
  }
}
