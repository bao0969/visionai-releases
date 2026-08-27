import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { DahuaH3AEAudioAdapter } from '@/lib/voice/camera-audio-adapter';
import { isVoiceAiEnabled } from '@/lib/voice/config';
import { TalkbackService } from '@/lib/voice/talkback-service';
import { MockTextToSpeechProvider } from '@/lib/voice/tts';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
export async function POST(request: NextRequest) {
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang bị tắt bởi VOICE_AI_ENABLED.' }, { status: 503, headers });
  const cameraId = request.nextUrl.searchParams.get('camera_id')?.trim();
  if (!cameraId) return NextResponse.json({ error: 'Thiếu camera_id.' }, { status: 400, headers });
  return NextResponse.json(await new TalkbackService(new DahuaH3AEAudioAdapter(), new MockTextToSpeechProvider()).speak(cameraId, 'Kiểm tra loa.'), { headers });
}
