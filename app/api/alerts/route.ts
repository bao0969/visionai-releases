import { readJsonObject, bodyErrorStatus } from '../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { clearAlerts, insertAlert, listAlerts } from '../../../lib/alert-history/store.ts';
import { verifySessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { respondWithStore, STORE_UNAVAILABLE_REASON } from '../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../lib/http/same-origin.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 6 * 1024 * 1024;

function text(value: unknown, maxLength: number) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

async function authorized(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

export async function GET(request: NextRequest) {
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  const requestedLimit = Number(request.nextUrl.searchParams.get('limit') || '50');
  const limit = Number.isSafeInteger(requestedLimit) ? requestedLimit : 50;
  return respondWithStore('alerts', noStoreHeaders, async () => (
    NextResponse.json({ alerts: await listAlerts(limit) }, { headers: noStoreHeaders })
  ));
}

export async function POST(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu cảnh báo quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu cảnh báo không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  const id = text(body.id, 200);
  const label = text(body.label, 300);
  const level = body.level === 'warning' || body.level === 'danger' ? body.level : null;
  const time = text(body.time, 100);
  const occurredAtText = text(body.occurred_at, 60);
  if (!id || !label || !level || !time || Number.isNaN(Date.parse(occurredAtText))) {
    return NextResponse.json({ error: 'Dữ liệu cảnh báo không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }
  const imageText = typeof body.image === 'string' && body.image.length <= MAX_BODY_BYTES ? body.image : '';
  const image = /^data:image\/(?:jpeg|png|webp);base64,/i.test(imageText) ? imageText : undefined;
  return respondWithStore('alerts', noStoreHeaders, async () => {
    const alert = await insertAlert({
      id,
      label,
      level,
      time,
      occurredAt: new Date(occurredAtText).toISOString(),
      cameraId: text(body.camera_id, 200) || 'default',
      image,
    });
    return NextResponse.json(
      alert ? { stored: true, alert } : { stored: false, reason: STORE_UNAVAILABLE_REASON },
      { headers: noStoreHeaders },
    );
  });
}

export async function DELETE(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  return respondWithStore('alerts', noStoreHeaders, async () => {
    const cleared = await clearAlerts();
    return NextResponse.json(
      cleared ? { cleared: true } : { cleared: false, reason: STORE_UNAVAILABLE_REASON },
      { headers: noStoreHeaders },
    );
  });
}
