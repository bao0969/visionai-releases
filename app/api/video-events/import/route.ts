import { readJsonBody, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server';
import { verifySessionToken, SESSION_COOKIE } from '@/lib/session';
import { importLegacyAlerts } from '@/lib/video-search/legacy-import';
import { respondWithStore } from '@/lib/db/store-response';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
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

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu lịch sử quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }
  let body: unknown;
  try { body = await readJsonBody(request, MAX_BODY_BYTES); }
  catch (error) { if (bodyErrorStatus(error) === 413) return NextResponse.json({ error: 'Dữ liệu yêu cầu quá lớn.' }, { status: 413, headers: noStoreHeaders }); return NextResponse.json({ imported: 0, skipped_duplicate: 0, skipped_invalid: 1, total: 1 }, { headers: noStoreHeaders }); }
  return respondWithStore('video-events', noStoreHeaders, async () => (
    NextResponse.json(await importLegacyAlerts(body), { headers: noStoreHeaders })
  ));
}
