import { createHash } from 'node:crypto';
import { buildTelegramCaption, sendTelegramAlert, telegramConfigured, type TelegramAlertPayload, type TelegramFailureReason } from './notify.ts';
import { messengerCredentials, sendMessengerImage, sendMessengerText } from '../electron/messenger-transport.ts';
import { isCameraPhotoAlert, type CameraPhotoAlert } from './camera-alert-policy.ts';

type AlertProvider = 'telegram' | 'zalo' | 'messenger' | 'off';
export type AlertNotificationResult = {
  sent: boolean;
  reason?: TelegramFailureReason | 'rate-limited' | 'window-closed';
  detail?: string;
};
export type AlertNotifier = Readonly<{
  provider: AlertProvider;
  label: string;
  configured: boolean;
  messengerRecipient?: string;
  send: (payload: TelegramAlertPayload & { photoAlert?: CameraPhotoAlert }) => Promise<AlertNotificationResult>;
}>;

export const ALERT_NOTIFICATION_LIMIT = 20;
export const ALERT_NOTIFICATION_WINDOW_MS = 60_000;

function configuredProvider(): AlertProvider {
  const choice = process.env.VISIONAI_ALERT_PROVIDER?.trim().toLowerCase();
  if (choice === 'zalo' || choice === 'telegram' || choice === 'messenger') return choice;
  if (choice) return 'off';
  return zaloCredentials() ? 'zalo' : 'telegram';
}

function zaloCredentials() {
  const token = process.env.ZALO_BOT_TOKEN?.trim();
  const chatId = process.env.ZALO_CHAT_ID?.trim();
  if (!token || !/^[a-zA-Z0-9._~:+-]{8,512}$/.test(token)
    || !chatId || !/^[a-zA-Z0-9._-]{1,128}$/.test(chatId)) return null;
  return { token, chatId };
}

async function sendZaloAlert(payload: TelegramAlertPayload): Promise<AlertNotificationResult> {
  const credential = zaloCredentials();
  if (!credential) return { sent: false, reason: 'not-configured', detail: 'Chưa cấu hình bot và cuộc trò chuyện Zalo.' };
  try {
    const response = await fetch(`https://bot-api.zaloplatforms.com/bot${encodeURIComponent(credential.token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The Bot API requires a reachable photo URL. Evidence images stay in the history store.
      body: JSON.stringify({ chat_id: credential.chatId, text: `VisionAI · ${buildTelegramCaption(payload)}`.slice(0, 2_000) }),
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    const result: unknown = await response.json().catch(() => null);
    const reply = result && typeof result === 'object' ? result as { ok?: unknown; error_code?: unknown } : null;
    if (response.ok && reply?.ok === true) return { sent: true };
    if (response.status === 429 || reply?.error_code === 429) {
      return { sent: false, reason: 'rate-limited', detail: 'Zalo đang giới hạn tần suất gửi.' };
    }
    if (response.status >= 500 || (response.ok && !reply)) {
      return { sent: false, reason: 'network', detail: 'Zalo tạm thời chưa trả về kết quả gửi.' };
    }
    return { sent: false, reason: 'rejected', detail: 'Zalo từ chối cảnh báo. Kiểm tra bot và cuộc trò chuyện đã ghép.' };
  } catch (error) {
    // A failed fetch can include the token-bearing endpoint in its message.
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { sent: false, reason: 'timeout', detail: 'Zalo không phản hồi kịp thời.' };
    }
    return { sent: false, reason: 'network', detail: 'Không kết nối được tới Zalo.' };
  }
}

export function alertNotifier(): AlertNotifier {
  const provider = configuredProvider();
  if (provider === 'messenger') {
    const credentials = messengerCredentials(process.env);
    return {
      provider, label: 'Messenger', configured: Boolean(credentials),
      messengerRecipient: credentials ? createHash('sha256').update(`${credentials.pageId}:${credentials.recipientId}`).digest('hex') : undefined,
      send: async (payload) => {
        if (!credentials) return { sent: false, reason: 'not-configured', detail: 'Chưa cấu hình Page và người nhận Messenger.' };
        if (isCameraPhotoAlert(payload.photoAlert)) return sendMessengerImage(credentials, payload.image);
        return sendMessengerText(credentials, `VisionAI · ${buildTelegramCaption(payload)}`);
      },
    };
  }
  if (provider === 'zalo') {
    return { provider, label: 'Zalo', configured: Boolean(zaloCredentials()), send: sendZaloAlert };
  }
  if (provider === 'telegram') {
    return { provider, label: 'Telegram', configured: telegramConfigured(), send: sendTelegramAlert };
  }
  return { provider, label: '', configured: false, send: async () => ({ sent: false, reason: 'not-configured' }) };
}
