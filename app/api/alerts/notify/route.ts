import { NextRequest, NextResponse } from 'next/server';
import { verifySessionToken, SESSION_COOKIE } from '@/lib/session';
import { sendTelegramAlert, telegramConfigured } from '@/lib/notify';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';
import { consumeSharedRateLimit } from '@/lib/http/shared-rate-limit-store';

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

  if (!telegramConfigured()) {
    return NextResponse.json({ sent: false, reason: 'not-configured' }, { headers: noStoreHeaders });
  }

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Ảnh bằng chứng quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  if (!(await consumeSharedRateLimit('telegram-notify', MAX_ALERTS_PER_WINDOW, WINDOW_MS)).allowed) {
    return NextResponse.json({ sent: false, reason: 'rate-limited' }, { status: 429, headers: noStoreHeaders });
  }

  let body: { label?: unknown; level?: unknown; time?: unknown; image?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Dữ liệu cảnh báo không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }

  const label = typeof body.label === 'string' ? body.label.slice(0, 300) : '';
  const level = body.level === 'danger' ? 'danger' : 'warning';
  const time = typeof body.time === 'string' ? body.time.slice(0, 60) : new Date().toISOString();
  const image = typeof body.image === 'string' && body.image.length <= MAX_BODY_BYTES ? body.image : undefined;
  if (!label) return NextResponse.json({ error: 'Thiếu nội dung cảnh báo.' }, { status: 400, headers: noStoreHeaders });

  const result = await sendTelegramAlert({ label, level, time, image });
  return NextResponse.json(result, { headers: noStoreHeaders });
}
