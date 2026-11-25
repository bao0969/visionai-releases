import type { UrgentCameraAlert } from './camera-alert-policy.ts';
import { claimSharedDelivery, consumeSharedRateLimit, settleSharedDelivery } from './http/shared-rate-limit-store.ts';

const E164 = /^\+[1-9]\d{7,14}$/;
const callWindowMs = 60_000;

export async function callForCameraAlert(behavior: UrgentCameraAlert, incidentId: string) {
  const account = process.env.TWILIO_ACCOUNT_SID?.trim();
  const key = process.env.TWILIO_API_KEY_SID?.trim();
  const secret = process.env.TWILIO_API_KEY_SECRET?.trim();
  const from = process.env.VISIONAI_CALL_FROM?.trim();
  const to = process.env.VISIONAI_CALL_TO?.trim();
  if (!account || !/^AC[\da-f]{32}$/i.test(account) || !key || !/^SK[\da-f]{32}$/i.test(key)
    || !secret || !from || !E164.test(from) || !to || !E164.test(to) || from === to) return 'not-configured';

  const deliveryKey = `camera-call:${incidentId}`;
  const claim = await claimSharedDelivery(deliveryKey);
  if (claim.outcome !== 'claimed') return 'already-attempted';

  // Reserve the attempt before the external call. If the connection drops after
  // Twilio queues it, retrying the image request must never ring the phone again.
  await settleSharedDelivery(deliveryKey, claim, true);
  const quota = await consumeSharedRateLimit('camera-telephone', 2, callWindowMs);
  if (!quota.allowed) return 'rate-limited';

  const condition = behavior === 'falling' ? 'có dấu hiệu một người bị té ngã' : 'phát hiện một người đang cầm dao';
  const twiml = `<Response><Say language="vi-VN" voice="Google.vi-VN-Standard-A">Cảnh báo Vision AI. Camera ${condition}. Vui lòng kiểm tra ngay.</Say></Response>`;
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${account}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` },
      body: new URLSearchParams({ From: from, To: to, Twiml: twiml, Timeout: '20' }),
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    const receipt = await response.json().catch(() => null) as { sid?: unknown; status?: unknown } | null;
    return response.ok && typeof receipt?.sid === 'string' && /^CA[\da-f]{32}$/i.test(receipt.sid)
      && (receipt.status === 'queued' || receipt.status === 'ringing' || receipt.status === 'in-progress')
      ? 'queued' : 'failed';
  } catch {
    return 'unconfirmed';
  }
}
