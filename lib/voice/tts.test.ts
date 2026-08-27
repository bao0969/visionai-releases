import assert from 'node:assert/strict';
import test from 'node:test';
import { convertPcm16, MockTextToSpeechProvider } from './tts.ts';

test('mock TTS creates deterministic PCM', async () => {
  const provider = new MockTextToSpeechProvider();
  const first = await provider.synthesize('xin chào');
  const second = await provider.synthesize('xin chào');
  assert.equal(first.pcm.byteLength, second.pcm.byteLength);
  assert.deepEqual(first.pcm, second.pcm);
});

test('PCM conversion downmixes and resamples 16-bit samples', () => {
  const stereo = new Int16Array([1000, 3000, 2000, 4000, 3000, 5000, 4000, 6000]);
  const output = convertPcm16(new Uint8Array(stereo.buffer), { sampleRate: 4, channels: 2 }, { sampleRate: 2, channels: 1 });
  assert.deepEqual([...new Int16Array(output.buffer)], [2000, 4000]);
});
