import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { isVoiceAiEnabled, isVoicePtzEnabled } from '@/lib/voice/config';
import { VOICE_SPEECH_START_THRESHOLD, VOICE_SPEECH_END_TIMEOUT_MS, VOICE_MAX_UTTERANCE_SECONDS, VOICE_MIN_UTTERANCE_SECONDS } from '@/lib/voice/vad';
import { getLastVoiceInteraction, getVoiceSettings, saveVoiceSettings, VoiceStoreUnavailableError } from '@/lib/voice/voice-store';
import type { VoiceActivationMode } from '@/lib/voice/activation';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const modes: VoiceActivationMode[] = ['disabled', 'wake_phrase', 'push_to_talk'];

async function authorized(request: NextRequest) { return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value); }

export async function GET(request: NextRequest) {
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  const cameraId = request.nextUrl.searchParams.get('camera_id')?.trim();
  if (!cameraId) return NextResponse.json({ error: 'Thiếu camera_id.' }, { status: 400, headers });
  const [settings, lastInteraction] = await Promise.all([
    getVoiceSettings(cameraId),
    getLastVoiceInteraction(cameraId),
  ]);
  return NextResponse.json({
    feature_enabled: isVoiceAiEnabled(),
    ptz_feature_enabled: isVoicePtzEnabled(),
    stt_ready: (process.env.VOICE_STT_PROVIDER || 'openai') === 'openai' && Boolean(process.env.OPENAI_API_KEY),
    vad_config: { speechStartThreshold: VOICE_SPEECH_START_THRESHOLD, speechEndTimeoutMs: VOICE_SPEECH_END_TIMEOUT_MS, maxUtteranceSeconds: VOICE_MAX_UTTERANCE_SECONDS, minUtteranceSeconds: VOICE_MIN_UTTERANCE_SECONDS },
    settings,
    last_interaction: lastInteraction,
  }, { headers });
}

export async function PUT(request: NextRequest) {
  // Cross-site callers cannot hold the SameSite=Strict session cookie; this is
  // the second barrier, so the cookie policy is not the only one.
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang bị tắt bởi VOICE_AI_ENABLED.' }, { status: 503, headers });
  const cameraId = request.nextUrl.searchParams.get('camera_id')?.trim();
  if (!cameraId) return NextResponse.json({ error: 'Thiếu camera_id.' }, { status: 400, headers });
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, 8 * 1024); } catch (error) { return NextResponse.json({ error: 'Dữ liệu cài đặt không hợp lệ.' }, { status: bodyErrorStatus(error), headers }); }
  const activationMode = typeof body.activation_mode === 'string' && modes.includes(body.activation_mode as VoiceActivationMode) ? body.activation_mode as VoiceActivationMode : undefined;
  const patch = {
    ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    ...(typeof body.voice_ptz_enabled === 'boolean' ? { voice_ptz_enabled: body.voice_ptz_enabled } : {}),
    ...(activationMode ? { activation_mode: activationMode } : {}),
    ...(typeof body.wake_phrase === 'string' ? { wake_phrase: body.wake_phrase.trim().slice(0, 80) || 'ai' } : {}),
    ...(typeof body.language === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(body.language) ? { language: body.language } : {}),
  };
  let settings;
  try {
    settings = await saveVoiceSettings(cameraId, patch);
  } catch (error) {
    // Never acknowledge a change that was not stored (e.g. Voice PTZ still on).
    if (error instanceof VoiceStoreUnavailableError) return NextResponse.json({ error: error.message }, { status: 503, headers });
    throw error;
  }
  return NextResponse.json({
    feature_enabled: true,
    ptz_feature_enabled: isVoicePtzEnabled(),
    settings,
  }, { headers });
}
