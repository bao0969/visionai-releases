import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { encodePcm16Wav, MAX_VOICE_AUDIO_BYTES } from '../../../../lib/voice/wav.ts';
import { POST } from './route.ts';

const secret = 'voice-transcribe-route-test-secret-value';
const wav = encodePcm16Wav(new Uint8Array(1024), 48_000);

function request(audio: Uint8Array, token?: string, origin = 'http://localhost', declaredSize = audio.length, language?: string) {
  const headers = new Headers({ host: 'localhost', origin, 'content-type': 'audio/wav', 'content-length': String(declaredSize) });
  if (language) headers.set('x-voice-language', language);
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  return new NextRequest('http://localhost/api/voice/transcribe', { method: 'POST', headers, body: Buffer.from(audio) });
}

test('transcribe route blocks unauthenticated and cross-origin audio', async () => {
  const previous = process.env.VISIONAI_SESSION_SECRET;
  process.env.VISIONAI_SESSION_SECRET = secret;
  try {
    const token = await createSessionToken();
    assert.equal((await POST(request(wav))).status, 401);
    assert.equal((await POST(request(wav, token, 'https://attacker.example'))).status, 403);
  } finally { if (previous === undefined) delete process.env.VISIONAI_SESSION_SECRET; else process.env.VISIONAI_SESSION_SECRET = previous; }
});

test('transcribe route validates audio size and WAV format before provider call', async () => {
  const previous = { secret: process.env.VISIONAI_SESSION_SECRET, enabled: process.env.VOICE_AI_ENABLED };
  process.env.VISIONAI_SESSION_SECRET = secret; process.env.VOICE_AI_ENABLED = 'true';
  try {
    const token = await createSessionToken();
    assert.equal((await POST(request(wav, token, 'http://localhost', MAX_VOICE_AUDIO_BYTES + 1))).status, 413);
    assert.equal((await POST(request(new Uint8Array(1024), token))).status, 400);
    assert.equal((await POST(request(wav, token, 'http://localhost', wav.length, 'invalid-locale'))).status, 400);
  } finally {
    if (previous.secret === undefined) delete process.env.VISIONAI_SESSION_SECRET; else process.env.VISIONAI_SESSION_SECRET = previous.secret;
    if (previous.enabled === undefined) delete process.env.VOICE_AI_ENABLED; else process.env.VOICE_AI_ENABLED = previous.enabled;
  }
});

test('transcribe route returns real provider text and safe upstream errors', async () => {
  const previous = { secret: process.env.VISIONAI_SESSION_SECRET, enabled: process.env.VOICE_AI_ENABLED,
    provider: process.env.VOICE_STT_PROVIDER, key: process.env.OPENAI_API_KEY, fetch: globalThis.fetch };
  process.env.VISIONAI_SESSION_SECRET = secret; process.env.VOICE_AI_ENABLED = 'true';
  process.env.VOICE_STT_PROVIDER = 'openai'; process.env.OPENAI_API_KEY = 'test-only-key';
  try {
    const token = await createSessionToken();
    globalThis.fetch = async () => Response.json({ text: 'AI quay sang phải' });
    const ok = await POST(request(wav, token));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json() as { transcript: string }).transcript, 'AI quay sang phải');
    globalThis.fetch = async () => new Response('secret upstream detail', { status: 503 });
    const failed = await POST(request(wav, token));
    assert.equal(failed.status, 502);
    assert.doesNotMatch(JSON.stringify(await failed.json()), /secret upstream detail/);
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.secret === undefined) delete process.env.VISIONAI_SESSION_SECRET; else process.env.VISIONAI_SESSION_SECRET = previous.secret;
    if (previous.enabled === undefined) delete process.env.VOICE_AI_ENABLED; else process.env.VOICE_AI_ENABLED = previous.enabled;
    if (previous.provider === undefined) delete process.env.VOICE_STT_PROVIDER; else process.env.VOICE_STT_PROVIDER = previous.provider;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});
