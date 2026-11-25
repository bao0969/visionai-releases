import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { verifySessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { buildAlertText, sendTelegramAlert, telegramConfigured } from '../../../../lib/notify.ts';
import { messengerConfigured, sendMessengerAlert } from '../../../../lib/notify-messenger.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { claimSharedDelivery, consumeSharedRateLimit, settleSharedDelivery, type SharedDeliveryClaim } from '../../../../lib/http/shared-rate-limit-store.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

// The dashboard already rate-limits itself with INCIDENT_REMINDER_MS before it
// ever calls this route, but a compromised or buggy tab must not be able to
// turn this into a way to spam - or bill - the operator's Telegram bot. Counted
// in the shared database: a count per serverless instance multiplied the budget
// by however many instances the platform was running.
const MAX_ALERTS_PER_WINDOW = 20;
const WINDOW_MS = 60_000;

// data URLs are base64, roughly 4/3 the binary size; 6 MB of text covers a
// generous JPEG frame with headroom, while still bounding the request body an
// authenticated-but-untrusted tab could send.
const MAX_BODY_BYTES = 6 * 1024 * 1024;

export async function POST(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });

  const channels = [
    ...(telegramConfigured() ? ['telegram' as const] : []),
    ...(messengerConfigured() ? ['messenger' as const] : []),
  ];
  if (!channels.length) {
    return NextResponse.json({ sent: false, reason: 'not-configured' }, { headers: noStoreHeaders });
  }

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Ảnh bằng chứng quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  if (!(await consumeSharedRateLimit('telegram-notify', MAX_ALERTS_PER_WINDOW, WINDOW_MS)).allowed) {
    return NextResponse.json({ sent: false, reason: 'rate-limited' }, { status: 429, headers: noStoreHeaders });
  }

  let body: { label?: unknown; level?: unknown; time?: unknown; image?: unknown; person?: unknown; camera?: unknown };
  try {
    body = await readJsonObject(request, MAX_BODY_BYTES);
  } catch (error) { return NextResponse.json({ error: 'Dữ liệu cảnh báo không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  const label = typeof body.label === 'string' ? body.label.slice(0, 300) : '';
  const level = body.level === 'danger' ? 'danger' : 'warning';
  const time = typeof body.time === 'string' ? body.time.slice(0, 60) : new Date().toISOString();
  const image = typeof body.image === 'string' && body.image.length <= MAX_BODY_BYTES ? body.image : undefined;
  if (!label) return NextResponse.json({ error: 'Thiếu nội dung cảnh báo.' }, { status: 400, headers: noStoreHeaders });
  const oneLine = (value: unknown, max: number) => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || undefined : undefined;
  const person = oneLine(body.person, 160);
  const camera = oneLine(body.camera, 80);

  // The browser retries with the same Idempotency-Key when it misses the answer;
  // a message that already went out on a channel must not go out there again.
  // Each channel has its own key, so a retry after Messenger failed and
  // Telegram succeeded resends only to Messenger.
  const rawKey = request.headers.get('idempotency-key') ?? '';
  const baseKey = /^[A-Za-z0-9_-]{1,100}$/.test(rawKey) ? rawKey : null;
  const results: Record<string, { sent: boolean; reason?: string; detail?: string; duplicate?: boolean }> = {};
  for (const channel of channels) {
    const key = baseKey ? `${channel}:${baseKey}` : null;
    let claim: SharedDeliveryClaim | undefined;
    if (key) {
      claim = await claimSharedDelivery(key);
      if (claim.outcome === 'already-sent') { results[channel] = { sent: true, duplicate: true }; continue; }
      if (claim.outcome === 'in-progress') { results[channel] = { sent: false, reason: 'in-progress' }; continue; }
    }
    const result = channel === 'telegram'
      ? await sendTelegramAlert({ label, level, time, image, person, camera })
      : await sendMessengerAlert({ text: buildAlertText({ label, level, time, person, camera }), image });
    if (key && claim) await settleSharedDelivery(key, claim, result.sent);
    results[channel] = result;
  }
  const outcomes = Object.values(results);
  const sent = outcomes.every((r) => r.sent);
  const failed = outcomes.find((r) => !r.sent);
  // A message that did not go out is not a 200: the caller's delivery report
  // used to count a Telegram timeout as delivered and never retried it.
  // Transient failures are 503 (retried), a rejection is 424 (not retried).
  const permanent = outcomes.filter((r) => !r.sent).every((r) => r.reason === 'rejected' || r.reason === 'window-closed');
  const status = sent ? 200 : permanent ? 424 : 503;
  const headers = failed?.reason === 'in-progress' ? { ...noStoreHeaders, 'Retry-After': '5' } : noStoreHeaders;
  return NextResponse.json({
    sent,
    ...(sent && outcomes.every((r) => r.duplicate) ? { duplicate: true } : {}),
    ...(failed ? { reason: failed.reason, detail: failed.detail } : {}),
    ...(results.telegram?.reason === 'invalid-image' && sent ? { reason: 'invalid-image', detail: results.telegram.detail } : {}),
    channels: results,
  }, { status, headers });
}
