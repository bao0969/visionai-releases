import type { CameraAudioCapabilities } from './types.ts';

export type AudioListenHandle = { chunks: AsyncIterable<Uint8Array>; stop(): Promise<void> };
export type TalkbackHandle = { stop(): Promise<void> };

export interface CameraAudioAdapter {
  getCapabilities(cameraId: string): Promise<CameraAudioCapabilities>;
  startListening(cameraId: string): Promise<AudioListenHandle>;
  stopListening(cameraId: string): Promise<void>;
  startTalkback(cameraId: string): Promise<TalkbackHandle>;
  sendAudio(cameraId: string, pcmChunk: Uint8Array): Promise<void>;
  stopTalkback(cameraId: string): Promise<void>;
}

export class UnsupportedTalkbackError extends Error {
  readonly talkback_supported = false;
}

type AudioTransport = {
  probe(cameraId: string): Promise<CameraAudioCapabilities>;
  listen?(cameraId: string): Promise<AudioListenHandle>;
};

export class GenericRTSPAudioAdapter implements CameraAudioAdapter {
  protected readonly transport?: AudioTransport;
  constructor(transport?: AudioTransport) { this.transport = transport; }
  async getCapabilities(cameraId: string) {
    if (this.transport) return this.transport.probe(cameraId);
    return unsupportedCapabilities(cameraId, 'Không có cầu nối Electron tới kho camera trong tiến trình này.');
  }
  async startListening(cameraId: string) {
    if (!this.transport?.listen) throw new Error(`Không thể đọc âm thanh camera ${cameraId}: cầu nối audio chưa khả dụng.`);
    return this.transport.listen(cameraId);
  }
  async stopListening() {}
  async startTalkback(): Promise<TalkbackHandle> { throw new UnsupportedTalkbackError('Generic RTSP không định nghĩa kênh talkback.'); }
  async sendAudio() { throw new UnsupportedTalkbackError('Talkback chưa được hỗ trợ.'); }
  async stopTalkback() {}
}

export class DahuaH3AEAudioAdapter extends GenericRTSPAudioAdapter {
  async startTalkback(): Promise<TalkbackHandle> {
    throw new UnsupportedTalkbackError('Chưa xác thực ONVIF backchannel hoặc Dahua /cgi-bin/audio.cgi?action=postAudio trên H3AE thật.');
  }
}

export function unsupportedCapabilities(cameraId: string, note: string): CameraAudioCapabilities {
  return { camera_id: cameraId, reachable: false, authenticated: false, audio_input_supported: false,
    codec: null, sample_rate: null, channel_count: null, rtsp_audio_available: false,
    talkback_supported: false, talkback_protocol: null, speaker_test: 'unsupported',
    probed_at: new Date().toISOString(), probe_note: note };
}
