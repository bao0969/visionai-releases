import assert from 'node:assert/strict';
import test from 'node:test';
import { probeCameraAudio } from './camera-audio-probe.ts';

test('web probe honestly reports unavailable hardware without throwing', async () => {
  const result = await probeCameraAudio('missing-camera');
  assert.equal(result.audio_input_supported, false);
  assert.equal(result.talkback_supported, false);
  assert.ok(result.probe_note.length > 10);
});
