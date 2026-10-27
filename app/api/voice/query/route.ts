import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { evaluateActivation } from '../../../../lib/voice/activation.ts';
import { isVoiceAiEnabled, isVoicePtzEnabled } from '../../../../lib/voice/config.ts';
import { VoiceAgentService } from '../../../../lib/voice/voice-agent.ts';
import { getVoiceSettings, insertVoiceInteraction } from '../../../../lib/voice/voice-store.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { redactedErrorMessage } from '../../../../lib/redact.ts';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const VOICE_QUERY_FAILED = 'Voice Agent không xử lý được yêu cầu.';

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
  if (!isVoiceAiEnabled()) return NextResponse.json({ error: 'Voice AI đang bị tắt bởi VOICE_AI_ENABLED.' }, { status: 503, headers });
  let body: { camera_id?: unknown; transcript?: unknown; session_id?: unknown; triggered?: unknown };
  try { body = await readJsonObject(request, 8 * 1024); } catch (error) { return NextResponse.json({ error: 'Dữ liệu truy vấn không hợp lệ.' }, { status: bodyErrorStatus(error), headers }); }
  const cameraId = typeof body.camera_id === 'string' ? body.camera_id.trim() : '';
  const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
  const sessionId = typeof body.session_id === 'string' ? body.session_id.trim().slice(0, 100) : undefined;
  if (!cameraId || !transcript) return NextResponse.json({ error: 'Thiếu camera_id hoặc transcript.' }, { status: 400, headers });
  if (transcript.length > 500) return NextResponse.json({ error: 'Transcript quá dài.' }, { status: 400, headers });
  const settings = await getVoiceSettings(cameraId);
  if (!settings.enabled) return NextResponse.json({ error: 'Voice AI chưa được bật cho camera này.' }, { status: 409, headers });
  const activation = evaluateActivation(transcript, { mode: settings.activation_mode, wakePhrases: settings.wake_phrase.split(','), triggered: body.triggered === true });
  if (!activation.accepted) return NextResponse.json({ ignored: true, reason: 'Không khớp chế độ kích hoạt hoặc wake phrase.' }, { headers });
  const started = performance.now();
  try {
    const response = await new VoiceAgentService().handle(activation.command || transcript, { cameraId, sessionId });
    const agentLatency = Math.round((performance.now() - started) * 100) / 100;
    const responseSessionId = response.data && typeof response.data === 'object' && 'session_id' in response.data ? String(response.data.session_id) : sessionId || crypto.randomUUID();
    const isPtz = Boolean(response.camera_action);
    const interaction = await insertVoiceInteraction({ session_id: responseSessionId, camera_id: cameraId, transcript, intent: response.intent,
      spoken_response: response.spoken_response, status: isPtz ? 'pending' : 'completed', stt_latency_ms: null, agent_latency_ms: agentLatency,
      tts_latency_ms: null, total_latency_ms: agentLatency, action_params: response.camera_action ? JSON.stringify(response.camera_action) : null,
      action_result: null });
    return NextResponse.json({ ...response, session_id: responseSessionId, interaction_id: interaction.id,
      ptz_permissions: { globalEnabled: isVoicePtzEnabled(), cameraEnabled: settings.voice_ptz_enabled }, activation }, { headers });
  } catch (error) {
    // A store or driver error can quote its configuration; it stays server-side, redacted.
    console.error('[voice] truy vấn Voice Agent thất bại.', {
      detail: redactedErrorMessage(error, 'không có chi tiết',
        [process.env.TURSO_AUTH_TOKEN, process.env.TURSO_DATABASE_URL, process.env.VISIONAI_SESSION_SECRET]),
    });
    return NextResponse.json({ error: VOICE_QUERY_FAILED }, { status: 500, headers });
  }
}
