import { readJsonObject, bodyErrorStatus } from '../../../../../lib/http/request-body.ts';
/**
 * One human ruling on one candidate.
 *
 * The rules that make a ruling trustworthy are in `applyReview`
 * (lib/ai-review/candidate.ts), not here: this route validates the request
 * shape, loads the stored candidate, and lets the domain model decide whether
 * the decision is coherent with it. A route that re-implemented "a corrected
 * label is only valid on a rejection" would be a second copy of the rule, free
 * to drift from the one the exporter trusts.
 *
 * `pending` is not an accepted verdict. Un-reviewing is not a review, and a
 * route that took it would let a client erase an answer a human gave.
 */

import { NextRequest, NextResponse } from 'next/server.js';
import { applyReview, isReviewerStatus, type ReviewDecision } from '../../../../../lib/ai-review/candidate.ts';
import { getCandidate, saveCandidateReview } from '../../../../../lib/ai-review/candidate-store.ts';
import { respondWithStore } from '../../../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../../lib/session.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 8 * 1024;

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
    return NextResponse.json({ error: 'Dữ liệu duyệt quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu duyệt không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  // The same predicate the domain model uses, so "which statuses may a reviewer
  // set" has one answer rather than a route-shaped copy of one.
  if (!isReviewerStatus(body.status)) {
    return NextResponse.json({ error: 'Dữ liệu duyệt không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }
  const status = body.status;
  const reasons = Array.isArray(body.reasons)
    ? body.reasons.filter((reason): reason is string => typeof reason === 'string').slice(0, 10).map((reason) => reason.slice(0, 60))
    : [];
  const decision: ReviewDecision = {
    status,
    reviewedAt: new Date().toISOString(),
    ...(typeof body.correctedLabel === 'string' && body.correctedLabel.trim()
      ? { correctedLabel: body.correctedLabel.trim().slice(0, 200) } : {}),
    ...(reasons.length ? { reasons } : {}),
    ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim().slice(0, 500) } : {}),
  };

  const { id } = await params;
  return respondWithStore('ai-review', noStoreHeaders, async () => {
    const existing = await getCandidate(id.slice(0, 200));
    if (!existing) {
      return NextResponse.json(
        { error: 'Không tìm thấy mẫu hoặc kho dữ liệu chưa sẵn sàng.' },
        { status: 404, headers: noStoreHeaders },
      );
    }
    let reviewed;
    try {
      reviewed = applyReview(existing, decision);
    } catch (error) {
      // `applyReview` throws only TypeError, and only with a message written for
      // the operator — no stored values, no internals.
      if (!(error instanceof TypeError)) throw error;
      return NextResponse.json({ error: error.message }, { status: 400, headers: noStoreHeaders });
    }
    const stored = await saveCandidateReview(reviewed);
    if (!stored) {
      return NextResponse.json(
        { error: 'Không lưu được kết quả duyệt.' },
        { status: 404, headers: noStoreHeaders },
      );
    }
    return NextResponse.json({ updated: true, candidate: stored }, { headers: noStoreHeaders });
  });
}
