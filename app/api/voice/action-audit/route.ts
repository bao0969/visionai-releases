import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { updateVoiceInteractionResult } from '@/lib/voice/voice-store';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function POST(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, 8 * 1024); } catch (error) { return NextResponse.json({ error: 'Dữ liệu audit không hợp lệ.' }, { status: bodyErrorStatus(error), headers }); }
  const id = typeof body.interaction_id === 'string' ? body.interaction_id.trim().slice(0, 100) : '';
  const ok = body.ok === true;
  const duration = Number(body.duration_ms);
  const error = typeof body.error === 'string' ? body.error.slice(0, 500) : undefined;
  if (!id || !Number.isFinite(duration) || duration < 0) return NextResponse.json({ error: 'Dữ liệu audit không hợp lệ.' }, { status: 400, headers });
  await updateVoiceInteractionResult(id, { status: ok ? 'completed' : 'failed', actionResult: JSON.stringify({ ok, ...(error ? { error } : {}) }), totalLatencyMs: duration });
  return NextResponse.json({ ok: true }, { headers });
}
