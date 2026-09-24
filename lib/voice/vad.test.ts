import assert from 'node:assert/strict';
import test from 'node:test';
import { PcmVoiceActivityDetector } from './vad.ts';

const RATE = 1_000;
function pcm(milliseconds: number, amplitude: number) {
  const samples = new Int16Array(milliseconds);
  for (let index = 0; index < samples.length; index += 1) samples[index] = index % 2 ? amplitude : -amplitude;
  return new Uint8Array(samples.buffer);
}

test('detects speech start and end', () => {
  const vad = new PcmVoiceActivityDetector({ speechStartThreshold: 0.02, speechEndTimeoutMs: 100, maxUtteranceSeconds: 2, minUtteranceSeconds: 0.1 });
  assert.equal(vad.feed(pcm(150, 4_000), RATE)[0]?.type, 'speech_start');
  assert.equal(vad.feed(pcm(100, 0), RATE)[0]?.type, 'speech_end');
});

test('rejects short noise blips', () => {
  const vad = new PcmVoiceActivityDetector({ speechStartThreshold: 0.02, speechEndTimeoutMs: 100, maxUtteranceSeconds: 2, minUtteranceSeconds: 0.2 });
  vad.feed(pcm(50, 4_000), RATE);
  assert.equal(vad.feed(pcm(100, 0), RATE)[0]?.type, 'rejected');
});

test('caps utterances at maximum duration', () => {
  const vad = new PcmVoiceActivityDetector({ speechStartThreshold: 0.02, speechEndTimeoutMs: 100, maxUtteranceSeconds: 0.2, minUtteranceSeconds: 0.05 });
  vad.feed(pcm(100, 4_000), RATE);
  assert.equal(vad.feed(pcm(100, 4_000), RATE)[0]?.type, 'max_duration');
});

test('silence emits no utterance and push-to-talk flush accepts only enough speech', () => {
  const vad = new PcmVoiceActivityDetector({ speechStartThreshold: 0.02, speechEndTimeoutMs: 100, maxUtteranceSeconds: 2, minUtteranceSeconds: 0.2 });
  assert.deepEqual(vad.feed(pcm(400, 0), RATE), []);
  assert.equal(vad.flush(), null);
  vad.feed(pcm(100, 4_000), RATE);
  assert.equal(vad.flush()?.type, 'rejected');
  vad.feed(pcm(250, 4_000), RATE);
  assert.equal(vad.flush()?.type, 'speech_end');
  assert.equal(vad.flush(), null);
});
