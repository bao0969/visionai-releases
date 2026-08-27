import type { CameraAudioAdapter } from './camera-audio-adapter.ts';
import type { TextToSpeechProvider } from './tts.ts';
import { convertPcm16 } from './tts.ts';

export class TalkbackService {
  private readonly adapter: CameraAudioAdapter;
  private readonly tts: TextToSpeechProvider;
  constructor(adapter: CameraAudioAdapter, tts: TextToSpeechProvider) { this.adapter = adapter; this.tts = tts; }
  async speak(cameraId: string, text: string, timeoutMs = 8_000) {
    const capabilities = await this.adapter.getCapabilities(cameraId);
    if (!capabilities.talkback_supported) return { talkback_supported: false, reason: capabilities.probe_note };
    try {
      await withTimeout(this.adapter.startTalkback(cameraId), timeoutMs);
      const audio = await withTimeout(this.tts.synthesize(text), timeoutMs);
      const pcm = convertPcm16(audio.pcm, audio, { sampleRate: capabilities.sample_rate || 8_000, channels: 1 });
      await withTimeout(this.adapter.sendAudio(cameraId, pcm), timeoutMs);
      return { talkback_supported: true, sent_bytes: pcm.byteLength };
    } finally {
      await this.adapter.stopTalkback(cameraId).catch(() => {});
    }
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Talkback quá thời gian chờ.')), timeoutMs);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}
