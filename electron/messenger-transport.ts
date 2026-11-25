type MessengerCredentials = Readonly<{ pageId: string; token: string; recipientId: string }>;

type MessengerDelivery =
  | { sent: true }
  | { sent: false; reason: 'rejected' | 'window-closed' | 'rate-limited' | 'network' | 'timeout' | 'invalid-image'; detail: string };

export function messengerCredentials(settings: Readonly<Record<string, string | undefined>>) {
  const pageId = settings.MESSENGER_PAGE_ID?.trim();
  const token = settings.MESSENGER_PAGE_ACCESS_TOKEN?.trim();
  const recipientId = settings.MESSENGER_RECIPIENT_PSID?.trim();
  if (!pageId || !/^[0-9]{1,32}$/.test(pageId) || !recipientId || !/^[0-9]{1,32}$/.test(recipientId)
    || pageId === recipientId || !token || !/^[A-Za-z0-9._~-]{16,2048}$/.test(token)) return null;
  return { pageId, token, recipientId };
}

export async function sendMessengerText(credentials: MessengerCredentials, message: string): Promise<MessengerDelivery> {
  const text = Array.from(message).slice(0, 2_000).join('');
  return sendMessengerMessage(credentials, JSON.stringify({
    messaging_type: 'UPDATE', recipient: { id: credentials.recipientId }, message: { text },
  }));
}

export async function sendMessengerImage(credentials: MessengerCredentials, dataUrl: string | undefined): Promise<MessengerDelivery> {
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl ?? '');
  if (!match || match[2].length % 4 !== 0 || match[2].length > 6 * 1024 * 1024) {
    return { sent: false, reason: 'invalid-image', detail: 'Không có ảnh bằng chứng hợp lệ để gửi Messenger.' };
  }
  const type = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  const form = new FormData();
  form.set('recipient', JSON.stringify({ id: credentials.recipientId }));
  form.set('messaging_type', 'UPDATE');
  form.set('message', JSON.stringify({ attachment: { type: 'image', payload: { is_reusable: false } } }));
  form.set('filedata', new Blob([bytes], { type }), type === 'image/jpeg' ? 'visionai.jpg' : 'visionai.png');
  return sendMessengerMessage(credentials, form);
}

async function sendMessengerMessage(credentials: MessengerCredentials, body: string | FormData): Promise<MessengerDelivery> {
  const { pageId, token, recipientId } = credentials;
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (typeof body === 'string') headers.set('Content-Type', 'application/json');
  try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${pageId}/messages`, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    const result: unknown = await response.json().catch(() => null);
    const reply = result && typeof result === 'object'
      ? result as { recipient_id?: unknown; message_id?: unknown; error?: { code?: number; error_subcode?: number; is_transient?: boolean } }
      : null;
    if (response.ok && !reply?.error && reply?.recipient_id === recipientId
      && typeof reply.message_id === 'string' && reply.message_id.length > 0) return { sent: true };

    // Graph errors can include request data. Only send our own messages back to the caller.
    const code = reply?.error?.code;
    const subcode = reply?.error?.error_subcode;
    if (subcode === 2018278 || subcode === 2018108) {
      return {
        sent: false, reason: 'window-closed',
        detail: 'Messenger đã hết cửa sổ 24 giờ. Hãy nhắn một tin từ tài khoản nhận tới Page rồi thử lại.',
      };
    }
    if (response.status === 429 || code === 4 || code === 17 || code === 32 || code === 341 || code === 613) {
      return { sent: false, reason: 'rate-limited', detail: 'Messenger đang giới hạn tần suất gửi.' };
    }
    if (response.status >= 500 || code === 1 || code === 2 || reply?.error?.is_transient === true) {
      return { sent: false, reason: 'network', detail: 'Dịch vụ Messenger đang gặp lỗi. Hãy thử lại sau.' };
    }
    if (response.ok && !reply?.error) {
      return { sent: false, reason: 'rejected', detail: 'Messenger chưa xác nhận tin nhắn. Kiểm tra cuộc trò chuyện trước khi gửi lại.' };
    }
    if (code === 190) {
      return { sent: false, reason: 'rejected', detail: 'Token của Facebook Page không hợp lệ hoặc đã hết hạn.' };
    }
    return {
      sent: false, reason: 'rejected',
      detail: 'Messenger từ chối gửi. Hãy nhắn cho Page từ tài khoản nhận trong 24 giờ qua và kiểm tra quyền pages_messaging, Page ID và PSID.',
    };
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { sent: false, reason: 'timeout', detail: 'Messenger không phản hồi kịp thời.' };
    }
    return { sent: false, reason: 'network', detail: 'Không kết nối được tới Messenger.' };
  }
}
