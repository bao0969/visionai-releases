import { readJsonObject, bodyErrorStatus } from '../../../../../lib/http/request-body.ts';
/**
 * The one mutating surface in the model lab, and the ceiling it stops at.
 *
 * A reviewer can record a benchmark verdict, start or stop shadow evaluation,
 * approve a candidate, or reject it. Approval sets a status and nothing else:
 * no file is copied, the manifest is untouched, and the runtime still cannot
 * reach the artifact.
 *
 * `promoted` is deliberately not reachable through this route. Promotion is a
 * separate, deliberate, human-run step outside the web application — which is
 * exactly what makes the automated part of the pipeline safe to leave running.
 * A request asking for it is refused with that reason rather than silently
 * ignored.
 */

import { NextRequest, NextResponse } from 'next/server.js';
import {
  advanceCandidate,
  approveCandidate,
  evaluateApprovalReadiness,
  rejectCandidate,
  type CandidateStatus,
} from '../../../../../lib/ai-review/candidate-registry.ts';
import { getCandidateModel, transitionCandidate } from '../../../../../lib/ai-review/model-lab-store.ts';
import { respondWithStore } from '../../../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../../lib/session.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 64 * 1024;

/** What a caller may ask for. `promote` is absent by construction. */
const ACTIONS = ['benchmark_passed', 'benchmark_failed', 'shadow', 'approve', 'reject'] as const;
type Action = typeof ACTIONS[number];

function isAction(value: unknown): value is Action {
  return typeof value === 'string' && (ACTIONS as readonly string[]).includes(value);
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    return NextResponse.json({ error: 'Dữ liệu quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  if (body.action === 'promote' || body.status === 'promoted') {
    // Named rather than lumped in with "invalid", so the refusal is legible to
    // whoever tried it.
    return NextResponse.json(
      { error: 'Thăng cấp lên production không thực hiện qua API. Đây là bước thủ công, có chủ đích, nằm ngoài ứng dụng web.' },
      { status: 403, headers: noStoreHeaders },
    );
  }
  if (!isAction(body.action)) {
    return NextResponse.json({ error: 'Hành động không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }
  const action = body.action;
  const notes = typeof body.notes === 'string' ? body.notes.slice(0, 500) : '';

  const { id } = await params;
  return respondWithStore('model-lab', noStoreHeaders, async () => {
    const existing = await getCandidateModel(id.slice(0, 200));
    if (!existing) {
      return NextResponse.json(
        { error: 'Không tìm thấy ứng viên hoặc kho dữ liệu chưa sẵn sàng.' },
        { status: 404, headers: noStoreHeaders },
      );
    }

    let updated;
    try {
      if (action === 'reject') {
        updated = rejectCandidate(existing, notes);
      } else if (action === 'approve') {
        // The gate is consulted here, not trusted to have been consulted
        // earlier: a candidate whose benchmark failed must not be approvable by
        // a client that simply posts the right action.
        const readiness = evaluateApprovalReadiness(existing);
        if (!readiness.ready) {
          return NextResponse.json({ error: readiness.reason }, { status: 409, headers: noStoreHeaders });
        }
        updated = approveCandidate(existing, 'visionai-operator', new Date().toISOString());
      } else {
        updated = advanceCandidate(existing, action as CandidateStatus, notes ? { notes } : {});
      }
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      // `advanceCandidate` and friends throw only TypeError, with messages
      // written for an operator — no paths, no internals.
      return NextResponse.json({ error: error.message }, { status: 409, headers: noStoreHeaders });
    }

    const outcome = await transitionCandidate(updated, existing.status);
    if (outcome.conflict) {
      return NextResponse.json({ error: 'Ứng viên đã được cập nhật bởi một yêu cầu khác. Hãy tải lại trước khi quyết định.' },
        { status: 409, headers: noStoreHeaders });
    }
    const stored = outcome.candidate;
    if (!stored) {
      return NextResponse.json({ error: 'Không lưu được thay đổi.' }, { status: 503, headers: noStoreHeaders });
    }
    return NextResponse.json({ updated: true, candidate: stored }, { headers: noStoreHeaders });
  });
}
