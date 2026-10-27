import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
/**
 * The candidate queue: read it, and add to it.
 *
 * Same contract as every other mutating route in this app, and by reusing the
 * same helpers rather than restating them: session cookie, same-origin check,
 * content-length ceiling, validated body, `no-store` on every response, and a
 * store failure reported as 503 by `respondWithStore` instead of escaping as a
 * bare 500.
 *
 * Two things are specific to this route and deliberate:
 *
 *  - `review` is not accepted on create. A candidate is born `pending` and there
 *    is no request shape that can make it anything else. A client that could
 *    post a pre-reviewed sample could write its own ground truth.
 *  - `anonymized` is not accepted either, and is forced to false. This
 *    repository has no anonymisation step; a client is not in a position to
 *    certify that one ran, and a sample that claims to be anonymised when it is
 *    not is worse than one that admits it is not.
 */

import { NextRequest, NextResponse } from 'next/server.js';
import {
  isCandidateReason,
  isReviewStatus,
  validateCandidateSample,
  type CandidateReason,
  type CandidateSample,
} from '../../../../lib/ai-review/candidate.ts';
import {
  countCandidatesByStatus,
  insertCandidate,
  listCandidates,
} from '../../../../lib/ai-review/candidate-store.ts';
import { respondWithStore, STORE_UNAVAILABLE_REASON } from '../../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
/** One inline thumbnail plus metadata. Far below the alert route's ceiling
 * because a candidate carries one small evidence image and never a clip. */
const MAX_BODY_BYTES = 1024 * 1024;
const SOURCE_TYPES = ['webcam', 'rtsp', 'imou', 'file', 'unknown'] as const;
const POSTURES = ['normal', 'abnormal', 'unknown'] as const;

function text(value: unknown, maxLength: number) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function score(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function wholeNumber(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, max) : 0;
}

async function authorized(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

function rejectCrossOrigin() {
  return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
    status: CROSS_ORIGIN_REJECTION.status,
    headers: CROSS_ORIGIN_REJECTION.headers,
  });
}

export async function GET(request: NextRequest) {
  if (!await authorized(request)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const params = request.nextUrl.searchParams;
  const statusParam = params.get('status');
  const orderParam = params.get('order');
  const requestedLimit = Number(params.get('limit') || '50');
  return respondWithStore('ai-review', noStoreHeaders, async () => {
    const [candidates, counts] = await Promise.all([
      listCandidates({
        ...(isReviewStatus(statusParam) ? { status: statusParam } : {}),
        ...(params.get('camera_id') ? { cameraId: text(params.get('camera_id'), 200) } : {}),
        limit: Number.isSafeInteger(requestedLimit) ? requestedLimit : 50,
        orderBy: orderParam === 'priority' ? 'priority' : 'created_at',
      }),
      countCandidatesByStatus(),
    ]);
    return NextResponse.json({ candidates, counts }, { headers: noStoreHeaders });
  });
}

export async function POST(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) return rejectCrossOrigin();
  if (!await authorized(request)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu mẫu quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu mẫu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }

  const prediction = (body.prediction ?? {}) as Record<string, unknown>;
  const source = (body.source ?? {}) as Record<string, unknown>;
  const evidence = (body.evidence ?? {}) as Record<string, unknown>;
  const environment = (body.environment ?? {}) as Record<string, unknown>;

  const confidence = score(prediction.confidence);
  const threshold = score(prediction.threshold);
  const reasons = Array.isArray(body.hardExampleReasons)
    ? [...new Set(body.hardExampleReasons.filter(isCandidateReason))] as CandidateReason[]
    : [];
  const sourceType = SOURCE_TYPES.find((type) => type === source.sourceType) ?? 'unknown';
  const posture = POSTURES.find((value) => value === environment.posture);
  const capturedAt = text(source.capturedAt, 60);
  const thumbnailText = typeof evidence.thumbnail === 'string' ? evidence.thumbnail : '';
  const thumbnail = /^data:image\/(?:jpeg|png|webp);base64,/i.test(thumbnailText) ? thumbnailText : undefined;
  const trackId = typeof environment.trackId === 'number' && Number.isSafeInteger(environment.trackId)
    ? environment.trackId
    : null;

  const candidate: CandidateSample = {
    id: text(body.id, 200),
    createdAt: new Date().toISOString(),
    source: {
      cameraId: text(source.cameraId, 200) || 'default',
      sourceType,
      capturedAt: Number.isFinite(Date.parse(capturedAt)) ? new Date(capturedAt).toISOString() : '',
    },
    prediction: {
      model: text(prediction.model, 100),
      // Never defaulted to a real-looking version. A sample whose provenance the
      // client could not supply says so, and can be filtered out later.
      modelVersion: text(prediction.modelVersion, 200) || 'unknown',
      label: text(prediction.label, 200),
      confidence: confidence ?? Number.NaN,
      threshold: threshold ?? Number.NaN,
    },
    hardExampleReasons: reasons,
    priority: typeof body.priority === 'number' && Number.isFinite(body.priority) && body.priority >= 0
      ? Math.min(body.priority, 1_000)
      : 0,
    evidence: {
      ...(thumbnail ? { thumbnail } : {}),
      ...(text(evidence.clipId, 200) ? { clipId: text(evidence.clipId, 200) } : {}),
      ...(typeof evidence.clipStartMs === 'number' && Number.isSafeInteger(evidence.clipStartMs)
        ? { clipStartMs: evidence.clipStartMs } : {}),
      ...(typeof evidence.clipEndMs === 'number' && Number.isSafeInteger(evidence.clipEndMs)
        ? { clipEndMs: evidence.clipEndMs } : {}),
    },
    environment: {
      frameWidth: wholeNumber(environment.frameWidth, 16_384),
      frameHeight: wholeNumber(environment.frameHeight, 16_384),
      ...(text(environment.cameraQuality, 60) ? { cameraQuality: text(environment.cameraQuality, 60) } : {}),
      ...(posture ? { posture } : {}),
      trackId,
    },
    // Not read from the request. A candidate is born unreviewed; there is no
    // body that can create one already carrying a human's answer.
    review: { status: 'pending' },
    privacy: {
      audioIncluded: false,
      // Forced, not trusted. See the file comment.
      anonymized: false,
    },
  };

  const errors = validateCandidateSample(candidate);
  if (errors.length) {
    // The paths are the client's own field names and carry no stored values, so
    // this is useful to a developer without leaking anything about the store.
    return NextResponse.json(
      { error: 'Dữ liệu mẫu không hợp lệ.', fields: errors.map((item) => item.path) },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const dedupKey = text(body.dedupKey, 300);
  return respondWithStore('ai-review', noStoreHeaders, async () => {
    const stored = await insertCandidate({ ...candidate, ...(dedupKey ? { dedupKey } : {}) });
    return NextResponse.json(
      stored ? { stored: true, candidate: stored } : { stored: false, reason: STORE_UNAVAILABLE_REASON },
      { headers: noStoreHeaders },
    );
  });
}
