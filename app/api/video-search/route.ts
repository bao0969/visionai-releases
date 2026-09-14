import { NextRequest, NextResponse } from 'next/server';
import { verifySessionToken, SESSION_COOKIE } from '@/lib/session';
import { searchVideoEvents } from '@/lib/video-search/search-service';
import { respondWithStore } from '@/lib/db/store-response';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 8 * 1024;
const MAX_QUERY_LENGTH = 500;

export async function POST(request: NextRequest) {
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Yêu cầu tìm kiếm quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: { query?: unknown };
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Dữ liệu tìm kiếm không hợp lệ.' }, { status: 400, headers: noStoreHeaders }); }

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
      note: 'Chưa có hệ thống ghi hình nên hiện chỉ có ảnh chụp bằng chứng; tạo clip chưa khả dụng.',
    }));
    return NextResponse.json({
      query,
      parsed_query: search.parsedQuery,
      total_results: search.totalResults,
      results,
    }, { headers: noStoreHeaders });
  });
}
