import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { ImouCloudAudioAdapter } from '@/lib/voice/camera-audio-adapter';
import { isVoiceAiEnabled } from '@/lib/voice/config';
import { TalkbackService } from '@/lib/voice/talkback-service';
import { MockTextToSpeechProvider } from '@/lib/voice/tts';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) return NextResponse.json(CROSS_ORIGIN_REJECTION.body,
    { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang bị tắt bởi VOICE_AI_ENABLED.' }, { status: 503, headers });
  const cameraId = request.nextUrl.searchParams.get('camera_id')?.trim();
  if (!cameraId) return NextResponse.json({ error: 'Thiếu camera_id.' }, { status: 400, headers });
  // Active hardware is Imou (IPC-S42FP-D), not a Dahua H3AE. Imou Cloud's
  // public OpenAPI has no two-way-talk endpoint (see camera-audio-adapter.ts),
  // so report that honestly rather than reusing an unrelated Dahua adapter.
  return NextResponse.json(await new TalkbackService(new ImouCloudAudioAdapter(), new MockTextToSpeechProvider()).speak(cameraId, 'Kiểm tra loa.'), { headers });
}
