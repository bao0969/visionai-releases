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

/** Imou Cloud (openapi.easy4ip.com) has no public REST endpoint for two-way
 * talk. The mobile app's talkback goes over a private P2P/DHHTTP transport
 * baked into Imou's closed openSDK, not the OpenAPI this project calls for
 * `accessToken`/`bindDeviceLive`/`getLiveStreamInfo` (see lib/imou.ts). There
 * is no server-to-server way to drive it, so this adapter must say that
 * honestly instead of silently reusing the unrelated Dahua adapter (which
 * previously made this route report a Dahua-specific error for a camera that
 * isn't a Dahua H3AE at all). */
export class ImouCloudAudioAdapter extends GenericRTSPAudioAdapter {
  async getCapabilities(cameraId: string): Promise<CameraAudioCapabilities> {
    return unsupportedCapabilities(cameraId, 'Imou Cloud OpenAPI (openapi.easy4ip.com) không cung cấp API loa/talkback công khai; tính năng này chưa được hỗ trợ cho camera Imou.');
  }
  async startTalkback(): Promise<TalkbackHandle> {
    throw new UnsupportedTalkbackError('Imou Cloud OpenAPI không có endpoint two-way-talk công khai. Loa camera Imou hiện chưa được hỗ trợ qua ứng dụng này.');
  }
}

export function unsupportedCapabilities(cameraId: string, note: string): CameraAudioCapabilities {
  return { camera_id: cameraId, reachable: false, authenticated: false, audio_input_supported: false,
    codec: null, sample_rate: null, channel_count: null, rtsp_audio_available: false,
    talkback_supported: false, talkback_protocol: null, speaker_test: 'unsupported',
    probed_at: new Date().toISOString(), probe_note: note };
}
