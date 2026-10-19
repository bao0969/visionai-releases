import assert from 'node:assert/strict';
import test from 'node:test';
import { MicrophoneVoiceCapture } from './microphone-voice.ts';

test('a capture cancelled while the permission prompt is open never starts, and releases the microphone', async () => {
  let grant!: (stream: MediaStream) => void;
  const stopped: string[] = [];
  const track = { stop: () => stopped.push('track'), onended: null, onmute: null };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>(resolve => { grant = resolve; }) } } });
  let contexts = 0;
  (globalThis as { AudioContext?: unknown }).AudioContext = class { constructor() { contexts += 1; } };
  const states: string[] = [];
  try {
    const capture = new MicrophoneVoiceCapture({
      vad: { speechStartThreshold: 0.02, speechEndTimeoutMs: 800, maxUtteranceSeconds: 10, minUtteranceSeconds: 0.3 },
      onUtterance: () => undefined, onState: state => states.push(state), onError: () => undefined,
    });
    const starting = capture.start();
    await capture.stop(false);
    grant(stream);
    await starting;
    assert.deepEqual(stopped, ['track'], 'the granted microphone is released');
    assert.equal(contexts, 0, 'no audio graph was built for the cancelled start');
    assert.ok(!states.includes('listening'));
  } finally {
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  }
});
