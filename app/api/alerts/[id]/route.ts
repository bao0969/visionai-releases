import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { FEEDBACK_REASONS, type FeedbackReason, type FeedbackVerdict } from '../../../../lib/ai-review/types.ts';
import { updateAlertFeedback } from '../../../../lib/alert-history/store.ts';
import { verifySessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { respondWithStore } from '../../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 8 * 1024;
const FEEDBACK_VERDICTS: readonly FeedbackVerdict[] = ['correct', 'wrong', 'unsure'];

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu phản hồi quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu phản hồi không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  const verdict = typeof body.verdict === 'string' && FEEDBACK_VERDICTS.includes(body.verdict as FeedbackVerdict)
    ? body.verdict as FeedbackVerdict
    : null;
  const reasons = Array.isArray(body.reasons) && body.reasons.every((reason) => (
    typeof reason === 'string' && FEEDBACK_REASONS.includes(reason as FeedbackReason)
  )) ? [...new Set(body.reasons)] as FeedbackReason[] : null;
  if (!verdict || !reasons || (verdict === 'wrong' && reasons.length === 0)) {
    return NextResponse.json({ error: 'Dữ liệu phản hồi không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }

  const { id } = await params;
  return respondWithStore('alerts', noStoreHeaders, async () => {
    const alert = await updateAlertFeedback(id.slice(0, 200), verdict, reasons);
    if (!alert) return NextResponse.json({ error: 'Không tìm thấy cảnh báo hoặc kho dữ liệu chưa sẵn sàng.' }, { status: 404, headers: noStoreHeaders });
    return NextResponse.json({ updated: true, alert }, { headers: noStoreHeaders });
  });
}
