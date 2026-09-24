import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePcm16Wav, validPcm16Wav } from './wav.ts';

test('PCM16 mono is encoded as a bounded valid WAV with the actual sample rate', () => {
  const wav = encodePcm16Wav(new Uint8Array(1024), 48_000);
  assert.equal(validPcm16Wav(wav), true);
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 48_000);
  wav[22] = 2;
  assert.equal(validPcm16Wav(wav), false);
});

test('invalid rates and odd PCM bytes are rejected', () => {
  assert.throws(() => encodePcm16Wav(new Uint8Array(3), 48_000));
  assert.throws(() => encodePcm16Wav(new Uint8Array(1024), 1_000));
});
