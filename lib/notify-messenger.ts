/**
 * Facebook Messenger alerts, sent by the operator's own Facebook Page to the
 * operator (the "Vision" page/chat), next to Telegram.
 *
 * Configuration (server-side only, never in browser code):
 * - MESSENGER_PAGE_ACCESS_TOKEN: the Page access token (Meta app, Messenger product);
 * - the recipient: paired from the dashboard by messaging a one-time code to the
 *   Page (lib/messenger/store.ts, needs MESSENGER_APP_SECRET and
 *   MESSENGER_VERIFY_TOKEN for the webhook), or fixed with MESSENGER_RECIPIENT_ID;
 * - MESSENGER_GRAPH_VERSION (optional, default v21.0).
 *
 * Messenger only lets a Page message someone freely within 24 hours of that
 * person's last message to the Page. Outside that window Meta rejects the send
 * (classified here as `window-closed`), so Telegram remains the dependable
 * channel; the operator can reopen the window by sending the Page any message.
 * The token travels in the Authorization header, never in a URL, and every
 * failure is reduced to a fixed class before it leaves this module.
 */

import { redactedErrorMessage } from './redact.ts';
import { messengerRecipient } from './messenger/store.ts';

export type MessengerFailureReason = 'not-configured' | 'timeout' | 'network' | 'window-closed' | 'rejected' | 'unknown';

const REASON_TEXT: Record<MessengerFailureReason, string> = {
  'not-configured': 'Chưa cấu hình Messenger trên máy chủ hoặc chưa ghép nối người nhận.',
  timeout: 'Messenger không phản hồi kịp thời.',
  network: 'Không kết nối được tới Messenger.',
  'window-closed': 'Messenger chặn tin vì đã quá 24 giờ kể từ tin nhắn cuối của bạn tới Page. Nhắn Page một tin để mở lại.',
  rejected: 'Messenger từ chối cảnh báo. Kiểm tra lại Page access token và recipient id.',
  unknown: 'Không gửi được cảnh báo qua Messenger.',
};

const TIMEOUT_MS = 8_000;

export function messengerTokenConfigured(): boolean {
  return Boolean(process.env.MESSENGER_PAGE_ACCESS_TOKEN);
}

/** A Page token and someone to send to. */
export async function messengerReady(): Promise<boolean> {
  return messengerTokenConfigured() && Boolean(await messengerRecipient());
}

export function describeMessengerFailure(reason: MessengerFailureReason): string {
  return REASON_TEXT[reason];
}

class MessengerRejection extends Error {
  readonly windowClosed: boolean;
  constructor(status: number, code: number | undefined, subcode: number | undefined) {
    super(`Messenger trả về ${status} (code ${code ?? '?'}/${subcode ?? '?'}).`);
    this.name = 'MessengerRejection';
    // Meta: code 10 / subcode 2018278 (and 2018108) = outside the allowed messaging window.
    this.windowClosed = code === 10 || subcode === 2018278 || subcode === 2018108;
  }
}

export function classifyMessengerFailure(error: unknown): MessengerFailureReason {
  if (error instanceof MessengerRejection) return error.windowClosed ? 'window-closed' : 'rejected';
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    if (error.name === 'TypeError') return 'network';
  }
  return 'unknown';
}

function graphUrl(): string {
  const version = /^v\d{1,2}\.\d$/.test(process.env.MESSENGER_GRAPH_VERSION ?? '') ? process.env.MESSENGER_GRAPH_VERSION : 'v21.0';
  return `https://graph.facebook.com/${version}/me/messages`;
}

async function post(body: BodyInit, token: string, json: boolean): Promise<void> {
  const response = await fetch(graphUrl(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok) return;
  let code: number | undefined, subcode: number | undefined;
  try {
    const payload = await response.json() as { error?: { code?: unknown; error_subcode?: unknown } };
    code = typeof payload.error?.code === 'number' ? payload.error.code : undefined;
    subcode = typeof payload.error?.error_subcode === 'number' ? payload.error.error_subcode : undefined;
  } catch { /* body is not needed beyond the codes */ }
  throw new MessengerRejection(response.status, code, subcode);
}

function imageBytes(image: string | undefined): Uint8Array<ArrayBuffer> | null {
  const match = image ? /^data:image\/(?:jpeg|png|webp);base64,([a-zA-Z0-9+/=]+)$/.exec(image) : null;
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64');
  const copy = new Uint8Array(new ArrayBuffer(decoded.byteLength));
  copy.set(decoded);
  return copy;
}

/** Text first (so the alert arrives even if the photo fails), then the evidence photo. */
export async function sendMessengerAlert(payload: { text: string; image?: string; messagingType?: 'UPDATE' | 'RESPONSE'; recipient?: string }):
Promise<{ sent: boolean; reason?: MessengerFailureReason; detail?: string }> {
  const token = process.env.MESSENGER_PAGE_ACCESS_TOKEN;
  const recipient = payload.recipient ?? await messengerRecipient();
  const messagingType = payload.messagingType ?? 'UPDATE';
  if (!token || !recipient) return { sent: false, reason: 'not-configured', detail: REASON_TEXT['not-configured'] };
  try {
    await post(JSON.stringify({
      recipient: { id: recipient },
      messaging_type: messagingType,
      message: { text: payload.text.slice(0, 1900) },
    }), token, true);
    const bytes = imageBytes(payload.image);
    if (bytes) {
      try {
        const form = new FormData();
        form.append('recipient', JSON.stringify({ id: recipient }));
        form.append('messaging_type', messagingType);
        form.append('message', JSON.stringify({ attachment: { type: 'image', payload: { is_reusable: false } } }));
        form.append('filedata', new Blob([bytes], { type: 'image/jpeg' }), 'evidence.jpg');
        await post(form, token, false);
      } catch (error) {
        // The alert text already went out; a missing photo is not a failed alert.
        console.error('[notify] Messenger không gửi được ảnh bằng chứng.', {
          reason: classifyMessengerFailure(error), detail: redactedErrorMessage(error, 'không có chi tiết', [token]),
        });
      }
    }
    return { sent: true };
  } catch (error) {
    const reason = classifyMessengerFailure(error);
    console.error('[notify] không gửi được cảnh báo Messenger.', { reason, detail: redactedErrorMessage(error, 'không có chi tiết', [token]) });
    return { sent: false, reason, detail: REASON_TEXT[reason] };
  }
}
