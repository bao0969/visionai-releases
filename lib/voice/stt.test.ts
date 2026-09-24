import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeechToTextProvider, MockSpeechToTextProvider, OpenAiSpeechToTextProvider } from './stt.ts';

test('mock provider remains a deterministic test fixture', async () => {
  assert.deepEqual(await new MockSpeechToTextProvider().transcribe(new TextEncoder().encode('AI quay trái')), { text: 'AI quay trái', confidence: 1 });
});

test('provider config rejects missing key and unknown providers', () => {
  assert.throws(() => new OpenAiSpeechToTextProvider(''), /OPENAI_API_KEY/);
  assert.throws(() => createSpeechToTextProvider('unknown'), /chưa được cấu hình/);
});

test('real provider sends WAV with configured model and language without exposing key in result', async () => {
  let calls = 0;
  const provider = new OpenAiSpeechToTextProvider('test-only-private-key', 'gpt-transcribe', async (input, init) => {
    calls += 1;
    assert.equal(input, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(init?.method, 'POST');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer test-only-private-key');
    const form = init?.body as FormData;
    assert.equal(form.get('model'), 'gpt-transcribe');
    assert.equal(form.get('language'), 'vi');
    assert.equal((form.get('file') as File).type, 'audio/wav');
    return Response.json({ text: '  AI quay trái  ' });
  });
  assert.deepEqual(await provider.transcribe(new Uint8Array(1024), { language: 'vi' }), { text: 'AI quay trái' });
  assert.equal(calls, 1);
});

test('real provider reports network and HTTP errors without leaking upstream response', async () => {
  const audio = new Uint8Array(1024);
  const network = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => { throw new Error('private network detail'); });
  await assert.rejects(() => network.transcribe(audio), /không phản hồi/);
  const http = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => new Response('secret response', { status: 429 }));
  await assert.rejects(() => http.transcribe(audio), /HTTP 429/);
});
