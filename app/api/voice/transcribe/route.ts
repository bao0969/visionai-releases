import { NextRequest, NextResponse } from 'next/server.js';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { isVoiceAiEnabled } from '../../../../lib/voice/config.ts';
import { createSpeechToTextProvider, isVoiceLanguageHint } from '../../../../lib/voice/stt.ts';
import { MAX_VOICE_AUDIO_BYTES, validPcm16Wav } from '../../../../lib/voice/wav.ts';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang tắt.' }, { status: 503, headers });
  if (request.headers.get('content-type') !== 'audio/wav') return NextResponse.json({ error: 'Chỉ nhận audio/wav PCM16 mono.' }, { status: 415, headers });
  const declaredSize = Number(request.headers.get('content-length') || 0);
  if (declaredSize > MAX_VOICE_AUDIO_BYTES) return NextResponse.json({ error: 'Audio quá lớn.' }, { status: 413, headers });
  if (!request.body) return NextResponse.json({ error: 'Thiếu audio.' }, { status: 400, headers });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_VOICE_AUDIO_BYTES) {
        await reader.cancel();
        return NextResponse.json({ error: 'Audio quá lớn.' }, { status: 413, headers });
      }
      chunks.push(value);
    }
  } catch { return NextResponse.json({ error: 'Không đọc được audio.' }, { status: 400, headers }); }
  const audio = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { audio.set(chunk, offset); offset += chunk.length; }
  if (!validPcm16Wav(audio)) return NextResponse.json({ error: 'WAV PCM16 mono không hợp lệ.' }, { status: 400, headers });
  const language = request.headers.get('x-voice-language') || process.env.VOICE_STT_LANGUAGE || 'vi';
  if (!isVoiceLanguageHint(language)) return NextResponse.json({ error: 'Mã ngôn ngữ STT không hợp lệ.' }, { status: 400, headers });
  let provider: ReturnType<typeof createSpeechToTextProvider>;
  try { provider = createSpeechToTextProvider(); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'STT chưa cấu hình.' }, { status: 503, headers }); }
  const started = performance.now();
  try {
    const result = await provider.transcribe(audio, { mimeType: 'audio/wav', language });
    return NextResponse.json({ transcript: result.text, stt_latency_ms: Math.round(performance.now() - started) }, { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Không nhận dạng được giọng nói.' }, { status: 502, headers });
  }
}
