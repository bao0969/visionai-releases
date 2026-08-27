export type DesktopCamera = {
  id: string;
  name: string;
  address: string;
  source: 'rtsp' | 'onvif';
  transcode: boolean;
};
export type DiscoveredCamera = { id: string; name: string; address: string };
export type CameraTestResult = {
  ok: boolean;
  codec?: 'h264' | 'h265' | 'unknown';
  needsTranscode?: boolean;
  error?: string;
};
export type CameraAudioProbeResult = {
  camera_id: string; reachable: boolean; authenticated: boolean; audio_input_supported: boolean;
  codec: string | null; sample_rate: number | null; channel_count: number | null; rtsp_audio_available: boolean;
  talkback_supported: boolean; talkback_protocol: string | null;
  speaker_test: 'not_run' | 'success' | 'failed' | 'unsupported'; probed_at: string; probe_note: string;
};
export type PtzAmount = 'small' | 'medium' | 'large';
export type PtzPreset = { id: string; name: string };
export type PtzCapabilities = {
  camera_id: string; ptz: boolean; pan: boolean; tilt: boolean; zoom: boolean; presets: boolean;
  absolute_move: boolean; relative_move: boolean; continuous_move: boolean; stop: boolean; reason?: string;
};
export type PtzResult = { ok: boolean; error?: string };

type Unsubscribe = () => void;
type DesktopBridge = {
  listCameras(): Promise<DesktopCamera[]>;
  addCamera(camera: { name?: string; url: string; source?: 'rtsp'; transcode?: boolean }): Promise<DesktopCamera[]>;
  deleteCamera(id: string): Promise<DesktopCamera[]>;
  discoverOnvif(): Promise<DiscoveredCamera[]>;
  addOnvifCamera(camera: {
    discoveryId: string;
    name?: string;
    username?: string;
    password?: string;
    transcode?: boolean;
  }): Promise<DesktopCamera[]>;
  testCamera(id: string): Promise<CameraTestResult>;
  probeCameraAudio(id: string): Promise<CameraAudioProbeResult>;
  startCamera(id: string): Promise<{ ok: boolean; error?: string }>;
  stopCamera(id: string): Promise<void>;
  getPtzCapabilities(id: string): Promise<PtzCapabilities>;
  panPtz(input: { cameraId: string; direction: 'left' | 'right'; amount: PtzAmount }): Promise<PtzResult>;
  tiltPtz(input: { cameraId: string; direction: 'up' | 'down'; amount: PtzAmount }): Promise<PtzResult>;
  stopPtz(id: string): Promise<PtzResult>;
  zoomPtz(input: { cameraId: string; direction: 'in' | 'out'; amount: PtzAmount }): Promise<PtzResult>;
  listPtzPresets(id: string): Promise<PtzPreset[]>;
  gotoPtzPreset(input: { cameraId: string; presetId: string }): Promise<PtzResult>;
  gotoPtzHome(id: string): Promise<PtzResult>;
  onCameraData(listener: (message: { id: string; chunk: Uint8Array }) => void): Unsubscribe;
  onCameraError(listener: (message: { id: string; message: string }) => void): Unsubscribe;
};

declare global {
  interface Window { visionai?: DesktopBridge }
}

/** Whether this build can talk to cameras directly. The browser build has no
 * preload bridge, so it simply never offers RTSP as a source. */
export function desktopBridge() {
  return typeof window === 'undefined' ? undefined : window.visionai;
}

// Keep roughly this many seconds behind the play head. A surveillance stream
// runs for hours, and without eviction the SourceBuffer eventually throws
// QuotaExceededError and playback dies with no obvious cause.
const MAX_BACK_BUFFER_S = 20;

/** Derive the codec string from the init segment instead of guessing it.
 * Chromium rejects appended data whose real profile does not match what the
 * SourceBuffer was created with, and an RTSP camera can be Baseline, Main or
 * High - so read the four bytes of avcC that say which. */
export function readAvcCodec(data: Uint8Array): string | null {
  for (let index = 0; index + 8 < data.length; index += 1) {
    if (data[index] !== 0x61 || data[index + 1] !== 0x76) continue; // 'a','v'
    if (data[index + 2] !== 0x63 || data[index + 3] !== 0x43) continue; // 'c','C'
    const profile = data[index + 5];
    const compatibility = data[index + 6];
    const level = data[index + 7];
    const hex = (value: number) => value.toString(16).padStart(2, '0');
    return `avc1.${hex(profile)}${hex(compatibility)}${hex(level)}`;
  }
  return null;
}

export type RtspSession = { stop: () => Promise<void> };

/** Play one RTSP camera into a video element. Resolves once the first frames
 * are decodable, so the caller can treat it like any other source becoming
 * ready, and rejects if the camera never produces any. */
export function playRtspCamera(
  video: HTMLVideoElement,
  cameraId: string,
  timeoutMs = 15_000,
): Promise<RtspSession> {
  const bridge = desktopBridge();
  if (!bridge) return Promise.reject(new Error('Nguồn RTSP chỉ dùng được trong ứng dụng máy tính.'));
  if (typeof MediaSource === 'undefined') {
    return Promise.reject(new Error('Trình duyệt không hỗ trợ Media Source Extensions.'));
  }

  return new Promise<RtspSession>((resolve, reject) => {
    const mediaSource = new MediaSource();
    const objectUrl = URL.createObjectURL(mediaSource);
    let sourceBuffer: SourceBuffer | null = null;
    let header: Uint8Array[] = [];
    const pending: Uint8Array[] = [];
    let settled = false;
    let stopped = false;

    const unsubscribers: Unsubscribe[] = [];
    let timer = 0;

    const cleanup = () => {
      stopped = true;
      window.clearTimeout(timer);
      for (const off of unsubscribers) off();
      unsubscribers.length = 0;
      URL.revokeObjectURL(objectUrl);
    };

    const stop = async () => {
      cleanup();
      await bridge.stopCamera(cameraId).catch(() => {});
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      void stop();
      reject(new Error(message));
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve({ stop });
    };

    const drain = () => {
      if (!sourceBuffer || sourceBuffer.updating || !pending.length) return;
      if (mediaSource.readyState !== 'open') return;

      // Evicting has to happen between appends, never during one.
      const buffered = sourceBuffer.buffered;
      if (buffered.length) {
        const keepFrom = video.currentTime - MAX_BACK_BUFFER_S;
        if (keepFrom > buffered.start(0) + 1) {
          try {
            sourceBuffer.remove(buffered.start(0), keepFrom);
            return;
          } catch {
            // A removal that the buffer will not accept is not worth failing
            // the stream over; the next pass tries again.
          }
        }
      }

      const chunk = pending.shift();
      if (!chunk) return;
      try {
        // IPC may type the backing storage as ArrayBufferLike. Copy it into a
        // renderer-owned ArrayBuffer, which is the exact BufferSource MSE accepts.
        const owned = new Uint8Array(chunk.byteLength);
        owned.set(chunk);
        sourceBuffer.appendBuffer(owned.buffer);
      } catch (error) {
        fail(error instanceof Error ? error.message : 'Không ghép được dữ liệu video.');
      }
    };

    const openBuffer = (codec: string) => {
      const mime = `video/mp4; codecs="${codec}"`;
      if (!MediaSource.isTypeSupported(mime)) {
        fail(`Máy không giải mã được luồng ${codec}. Bật "chuyển mã" cho camera này.`);
        return;
      }
      try {
        sourceBuffer = mediaSource.addSourceBuffer(mime);
      } catch (error) {
        fail(error instanceof Error ? error.message : 'Không mở được bộ đệm video.');
        return;
      }
      sourceBuffer.mode = 'segments';
      sourceBuffer.addEventListener('updateend', drain);
      sourceBuffer.addEventListener('error', () => fail('Bộ đệm video báo lỗi.'));
      // Everything buffered while waiting for the codec goes in first, in order.
      pending.unshift(...header);
      header = [];
      drain();
    };

    mediaSource.addEventListener('sourceopen', () => {
      unsubscribers.push(bridge.onCameraData(({ id, chunk }) => {
        if (id !== cameraId || stopped) return;
        const bytes = new Uint8Array(chunk);
        if (!sourceBuffer) {
          header.push(bytes);
          // avcC lives in the moov box, which FFmpeg emits first; scanning the
          // accumulated header rather than one chunk covers it arriving split.
          const combined = header.length === 1 ? header[0] : concat(header);
          const codec = readAvcCodec(combined);
          if (codec) openBuffer(codec);
          return;
        }
        pending.push(bytes);
        drain();
      }));

      unsubscribers.push(bridge.onCameraError(({ id, message }) => {
        if (id !== cameraId || stopped) return;
        fail(message);
      }));

      void bridge.startCamera(cameraId).then((result) => {
        if (!result.ok) fail(result.error || 'Không mở được camera.');
      }).catch((error: unknown) => {
        fail(error instanceof Error ? error.message : 'Không mở được camera.');
      });
    }, { once: true });

    video.addEventListener('loadeddata', succeed, { once: true });
    video.srcObject = null;
    video.src = objectUrl;

    timer = window.setTimeout(
      () => fail('Camera không trả về hình sau khi kết nối. Kiểm tra địa chỉ RTSP và mật khẩu.'),
      timeoutMs,
    );
  });
}

function concat(parts: Uint8Array[]) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}
