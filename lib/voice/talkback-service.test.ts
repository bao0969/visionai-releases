import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioListenHandle, CameraAudioAdapter, TalkbackHandle } from './camera-audio-adapter.ts';
import { TalkbackService } from './talkback-service.ts';
import { MockTextToSpeechProvider } from './tts.ts';
import type { CameraAudioCapabilities } from './types.ts';

function adapter(options: { supported?: boolean; startError?: boolean; sendError?: boolean; hang?: boolean } = {}) {
  const calls: string[] = [];
  const capabilities: CameraAudioCapabilities = { camera_id: 'camera-1', reachable: true, authenticated: true,
    audio_input_supported: true, codec: 'pcm_alaw', sample_rate: 8_000, channel_count: 1, rtsp_audio_available: true,
    talkback_supported: options.supported !== false, talkback_protocol: 'mock', speaker_test: 'not_run', probed_at: new Date().toISOString(), probe_note: 'mock' };
  const mock: CameraAudioAdapter = {
    async getCapabilities() { calls.push('capabilities'); return capabilities; },
    async startListening() { return {} as AudioListenHandle; }, async stopListening() {},
    async startTalkback() { calls.push('start'); if (options.startError) throw new Error('start failed'); return { stop: async () => {} } as TalkbackHandle; },
    async sendAudio() { calls.push('send'); if (options.sendError) throw new Error('send failed'); if (options.hang) await new Promise(() => {}); },
    async stopTalkback() { calls.push('stop'); },
  };
  return { mock, calls };
}

test('returns unsupported without opening talkback', async () => {
  const { mock, calls } = adapter({ supported: false });
  assert.equal((await new TalkbackService(mock, new MockTextToSpeechProvider()).speak('camera-1', 'test')).talkback_supported, false);
  assert.deepEqual(calls, ['capabilities']);
});

test('sends PCM and always stops after success', async () => {
  const { mock, calls } = adapter();
  await new TalkbackService(mock, new MockTextToSpeechProvider()).speak('camera-1', 'test');
  assert.deepEqual(calls, ['capabilities', 'start', 'send', 'stop']);
});

test('always attempts stop after start and send errors', async () => {
  for (const options of [{ startError: true }, { sendError: true }]) {
    const { mock, calls } = adapter(options);
    await assert.rejects(new TalkbackService(mock, new MockTextToSpeechProvider()).speak('camera-1', 'test'));
    assert.equal(calls.at(-1), 'stop');
  }
});

test('times out and still stops', async () => {
  const { mock, calls } = adapter({ hang: true });
  await assert.rejects(new TalkbackService(mock, new MockTextToSpeechProvider()).speak('camera-1', 'test', 5), /thời gian/);
  assert.equal(calls.at(-1), 'stop');
});
