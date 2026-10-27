import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server';
import { verifySessionToken, SESSION_COOKIE } from '@/lib/session';
import { insertVideoEvent, type VideoEventAttributes } from '@/lib/video-search/event-store';
import { respondWithStore, STORE_UNAVAILABLE_REASON } from '@/lib/db/store-response';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 6 * 1024 * 1024;

function text(value: unknown, maxLength: number) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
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
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu sự kiện quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu sự kiện không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  const label = text(body.label, 300);
  if (!label) return NextResponse.json({ error: 'Thiếu nội dung sự kiện.' }, { status: 400, headers: noStoreHeaders });
  const occurredAtText = text(body.occurred_at, 60);
  const occurredAt = Number.isNaN(Date.parse(occurredAtText)) ? new Date().toISOString() : new Date(occurredAtText).toISOString();
  const rawAttributes = body.attributes;
  const attributes = rawAttributes && typeof rawAttributes === 'object' && !Array.isArray(rawAttributes)
    ? Object.fromEntries(Object.entries(rawAttributes).slice(0, 30).filter(([, value]) => (
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null
    ))) as VideoEventAttributes
    : {};
  const snapshotText = typeof body.snapshot === 'string' && body.snapshot.length <= MAX_BODY_BYTES ? body.snapshot : '';
  const snapshot = /^data:image\/(?:jpeg|png|webp);base64,/i.test(snapshotText) ? snapshotText : null;
  const confidenceNumber = Number(body.confidence);

  return respondWithStore('video-events', noStoreHeaders, async () => {
    const event = await insertVideoEvent({
      cameraId: text(body.camera_id, 200) || 'default',
      cameraName: text(body.camera_name, 200) || 'Camera mặc định',
      objectType: text(body.object_type, 80) || 'event',
      label,
      attributes,
      zone: text(body.zone, 200),
      confidence: Number.isFinite(confidenceNumber) ? Math.min(Math.max(confidenceNumber, 0), 1) : 0,
      occurredAt,
      snapshot,
    });
    return NextResponse.json(
      event ? { ingested: true, id: event.id } : { ingested: false, reason: STORE_UNAVAILABLE_REASON },
      { headers: noStoreHeaders },
    );
  });
}
