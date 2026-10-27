import { readJsonObject, bodyErrorStatus } from '../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server';
import { verifySessionToken, SESSION_COOKIE } from '@/lib/session';
import { searchVideoEvents } from '@/lib/video-search/search-service';
import { respondWithStore } from '@/lib/db/store-response';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 8 * 1024;
const MAX_QUERY_LENGTH = 500;

type ClipAttributes = Record<string, unknown>;

function positiveNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** What this event can say about footage, in its own terms. */
function describeClip(attributes: ClipAttributes) {
  const durationMs = positiveNumber(attributes.clip_duration_ms);
  if (attributes.clip_available !== true || durationMs === null) {
    return {
      clip_available: false,
      clip_duration_ms: null,
      note: 'Sự kiện này chỉ có ảnh chụp bằng chứng, không có đoạn video kèm theo.',
    };
  }
  return {
    clip_available: true,
    clip_duration_ms: durationMs,
    note: `Có sẵn ${Math.round(durationMs / 1000)} giây video trước thời điểm cảnh báo, `
      + 'giữ trên thiết bị đã ghi nhận sự kiện.',
  };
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
    return NextResponse.json({ error: 'Yêu cầu tìm kiếm quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: { query?: unknown };
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu tìm kiếm không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  const query = typeof body.query === 'string' ? body.query.trim() : '';
  if (!query) return NextResponse.json({ error: 'Thiếu nội dung tìm kiếm.' }, { status: 400, headers: noStoreHeaders });
  if (query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json({ error: 'Nội dung tìm kiếm quá dài.' }, { status: 400, headers: noStoreHeaders });
  }

  return respondWithStore('video-search', noStoreHeaders, async () => {
    const search = await searchVideoEvents(query);
    const results = search.results.map((event) => ({
      camera_id: event.cameraId,
      timestamp: event.occurredAt,
      object_id: event.id,
      object_type: event.objectType,
      label: event.label,
      attributes: event.attributes,
      camera_name: event.cameraName,
      zone: event.zone,
      confidence: event.confidence,
      snapshot_url: event.snapshot,
      clip_url: null,
      start_time: event.occurredAt,
      end_time: event.occurredAt,
      // The blanket note was written when nothing recorded video at all. Events
      // raised since the clip buffer went in say what they actually hold, and
      // clip_url stays null because the bytes live in the browser that saw them,
      // not on a server: saying "there is footage, here is how long" is true,
      // and "here is a link" would not be.
      ...describeClip(event.attributes),
    }));
    return NextResponse.json({
      query,
      parsed_query: search.parsedQuery,
      total_results: search.totalResults,
      results,
    }, { headers: noStoreHeaders });
  });
}
