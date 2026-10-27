import { readJsonObject, bodyErrorStatus } from '../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../lib/session.ts';
import {
  parseRuntimeTelemetry,
  runtimeTelemetryDatabase,
  storeRuntimeTelemetry,
} from '../../../lib/diagnostics/telemetry.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const MAX_BODY_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'Telemetry phải là JSON.' }, { status: 415, headers: noStoreHeaders });
  }
  const contentLength = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(contentLength) || contentLength <= 0 || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Telemetry quá lớn hoặc thiếu kích thước.' }, { status: 413, headers: noStoreHeaders });
  }

  let body: unknown;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Telemetry không phải JSON hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  const parsed = parseRuntimeTelemetry(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: 400, headers: noStoreHeaders });
  }

  try {
    const result = await storeRuntimeTelemetry(await runtimeTelemetryDatabase(), parsed.value);
    return NextResponse.json(
      result === 'stored' ? { accepted: true } : { accepted: false, reason: 'rate_limited' },
      { status: result === 'stored' ? 202 : 429, headers: noStoreHeaders },
    );
  } catch {
    // Telemetry is best-effort. Do not expose database errors and do not make a
    // monitoring failure look like a camera failure to the caller.
    return NextResponse.json(
      { accepted: false, reason: 'temporarily_unavailable' },
      { status: 503, headers: noStoreHeaders },
    );
  }
}
