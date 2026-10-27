import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { probeCameraAudio } from '@/lib/voice/camera-audio-probe';
import { isVoiceAiEnabled } from '@/lib/voice/config';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) return NextResponse.json(CROSS_ORIGIN_REJECTION.body,
    { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang bị tắt bởi VOICE_AI_ENABLED.' }, { status: 503, headers });
  const cameraId = request.nextUrl.searchParams.get('camera_id')?.trim();
  if (!cameraId) return NextResponse.json({ error: 'Thiếu camera_id.' }, { status: 400, headers });
  try { return NextResponse.json(await probeCameraAudio(cameraId), { headers }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Không probe được camera.' }, { status: 502, headers }); }
}
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
