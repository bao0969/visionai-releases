import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeechToTextProvider, MockSpeechToTextProvider, OpenAiSpeechToTextProvider } from './stt.ts';

const audio = new Uint8Array(1024);

test('mock provider remains a deterministic test fixture', async () => {
  assert.deepEqual(await new MockSpeechToTextProvider().transcribe(new TextEncoder().encode('AI quay trái')), { text: 'AI quay trái', confidence: 1 });
});

test('provider config rejects missing key, invalid model and unknown provider', () => {
  assert.throws(() => new OpenAiSpeechToTextProvider(''), /OPENAI_API_KEY/);
  assert.throws(() => new OpenAiSpeechToTextProvider('test-only-key', 'invalid/model'), /VOICE_STT_MODEL/);
  assert.throws(() => new OpenAiSpeechToTextProvider('test-only-key', 'gpt-future-transcribe'), /VOICE_STT_MODEL/);
  assert.throws(() => createSpeechToTextProvider('unknown'), /chưa được cấu hình/);
});

test('gpt-transcribe multipart has file, model and languages[]; no singular language', async () => {
  let calls = 0;
  const provider = new OpenAiSpeechToTextProvider('test-only-private-key', 'gpt-transcribe', async (input, init) => {
    calls += 1;
    assert.equal(input, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(init?.headers, { Authorization: 'Bearer test-only-private-key' });
    const form = init?.body as FormData;
    assert.ok(form instanceof FormData);
    assert.equal(form.get('model'), 'gpt-transcribe');
    assert.deepEqual(form.getAll('languages[]'), ['vi']);
    assert.equal(form.has('language'), false);
    const file = form.get('file');
    assert.ok(file instanceof File);
    assert.equal(file.name, 'utterance.wav');
    assert.equal(file.type, 'audio/wav');
    assert.equal(file.size, audio.byteLength);
    const wire = await new Request(String(input), init).text();
    assert.match(wire, /name="languages\[\]"\r\n\r\nvi/);
    assert.doesNotMatch(wire, /name="language"/);
    return Response.json({ text: '  AI quay trái  ' });
  });
  assert.deepEqual(await provider.transcribe(audio, { language: 'vi' }), { text: 'AI quay trái' });
  assert.equal(calls, 1);
});

test('supported legacy transcription models use singular language and never languages[]', async () => {
  for (const model of ['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-mini-transcribe-2025-12-15']) {
    const provider = new OpenAiSpeechToTextProvider('test-only-key', model, async (_input, init) => {
      const form = init?.body as FormData;
      assert.equal(form.get('model'), model);
      assert.equal(form.get('language'), 'en');
      assert.equal(form.has('languages[]'), false);
      return Response.json({ text: 'Hello' });
    });
    assert.deepEqual(await provider.transcribe(audio, { language: 'en' }), { text: 'Hello' });
  }
});

test('invalid language is rejected before network request', async () => {
  let calls = 0;
  const provider = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => { calls += 1; return Response.json({ text: 'unexpected' }); });
  await assert.rejects(() => provider.transcribe(audio, { language: 'vi\r\nAuthorization: bad' }), /ngôn ngữ/);
  await assert.rejects(() => provider.transcribe(audio, { language: 'en-US' }), /ngôn ngữ/);
  assert.equal(calls, 0);
});

test('upstream 400, 401, 429 and 500 are reported without response content', async () => {
  for (const status of [400, 401, 429, 500]) {
    const provider = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => new Response('private upstream body', { status }));
    await assert.rejects(() => provider.transcribe(audio), (error: unknown) => {
      assert.match((error as Error).message, new RegExp(`HTTP ${status}`));
      assert.doesNotMatch((error as Error).message, /private upstream body|test-only-key/);
      return true;
    });
  }
});

test('timeout and network errors do not expose transport details', async () => {
  for (const cause of [new DOMException('private timeout detail', 'TimeoutError'), new Error('private network detail')]) {
    const provider = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => { throw cause; });
    await assert.rejects(() => provider.transcribe(audio), (error: unknown) => {
      assert.match((error as Error).message, /không phản hồi/);
      assert.doesNotMatch((error as Error).message, /private/);
      return true;
    });
  }
});

test('malformed JSON, missing text and empty transcript fail closed', async () => {
  const responses = [new Response('{broken', { status: 200, headers: { 'content-type': 'application/json' } }), Response.json({ error: 'private error' }), Response.json({ text: '  ' })];
  for (const response of responses) {
    const provider = new OpenAiSpeechToTextProvider('test-only-key', 'gpt-transcribe', async () => response);
    await assert.rejects(() => provider.transcribe(audio));
  }
});
