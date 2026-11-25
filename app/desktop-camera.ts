import {
  openRtspStream,
  type ClipRecorder,
  type MediaElementLike,
  type RtspDataMessage,
  type RtspEnvironment,
  type RtspErrorMessage,
  type RtspRuntimeFailure,
  type RtspStreamState,
} from './rtsp-stream.ts';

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
  openLocalSession?(): Promise<void>;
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
  startCamera(id: string): Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  stopCamera(id: string): Promise<void>;
  getPtzCapabilities(id: string): Promise<PtzCapabilities>;
  panPtz(input: { cameraId: string; direction: 'left' | 'right'; amount: PtzAmount }): Promise<PtzResult>;
  tiltPtz(input: { cameraId: string; direction: 'up' | 'down'; amount: PtzAmount }): Promise<PtzResult>;
  stopPtz(id: string): Promise<PtzResult>;
  zoomPtz(input: { cameraId: string; direction: 'in' | 'out'; amount: PtzAmount }): Promise<PtzResult>;
  listPtzPresets(id: string): Promise<PtzPreset[]>;
  gotoPtzPreset(input: { cameraId: string; presetId: string }): Promise<PtzResult>;
  gotoPtzHome(id: string): Promise<PtzResult>;
  onCameraData(listener: (message: RtspDataMessage) => void): Unsubscribe;
  onCameraError(listener: (message: RtspErrorMessage) => void): Unsubscribe;
};

declare global {
  interface Window { visionai?: DesktopBridge }
}

/** Whether this build can talk to cameras directly. The browser build has no
 * preload bridge, so it simply never offers RTSP as a source. */
export function desktopBridge() {
  return typeof window === 'undefined' ? undefined : window.visionai;
}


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

export type RtspSession = {
  stop: () => Promise<void>;
  state: () => RtspStreamState;
};

export type PlayRtspOptions = {
  /** Expose cancellation before waiting for the first decodable frame. */
  onSession?: (session: RtspSession) => void;
  /** Optional. Handed the fragments as they play, so an alert raised later can
   * carry the seconds before it without a second connection to the camera. */
  clipRecorder?: ClipRecorder;
  timeoutMs?: number;
  /** Called for every failure after the stream has started playing. The startup
   * promise has already resolved by then, so this is the only channel that can
   * tell the operator the camera stopped - see app/rtsp-stream.ts for why the
   * previous single `settled` flag silently swallowed all of them. */
  onRuntimeError?: (failure: RtspRuntimeFailure) => void;
  onStateChange?: (state: RtspStreamState) => void;
};

/** Bind the stream machine in app/rtsp-stream.ts to the real browser APIs. */
export function browserRtspEnvironment(): RtspEnvironment {
  const bridge = desktopBridge();
  if (!bridge) throw new Error('Nguồn RTSP chỉ dùng được trong ứng dụng máy tính.');
  if (typeof MediaSource === 'undefined') {
    throw new Error('Trình duyệt không hỗ trợ Media Source Extensions.');
  }
  return {
    bridge,
    createMediaSource: () => {
      const mediaSource = new MediaSource();
      const url = URL.createObjectURL(mediaSource);
      return { mediaSource, url, revoke: () => URL.revokeObjectURL(url) };
    },
    isTypeSupported: (mime) => MediaSource.isTypeSupported(mime),
    now: () => performance.now(),
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle),
  };
}

/** Play one RTSP camera into a video element. Resolves once the first frames
 * are decodable, so the caller can treat it like any other source becoming
 * ready, and rejects if the camera never produces any. Failures after that
 * point arrive through `onRuntimeError`, not through this promise. */
export function playRtspCamera(
  video: HTMLVideoElement,
  cameraId: string,
  options: PlayRtspOptions = {},
): Promise<RtspSession> {
  let env: RtspEnvironment;
  try {
    env = browserRtspEnvironment();
  } catch (reason) {
    return Promise.reject(reason instanceof Error ? reason : new Error(String(reason)));
  }

  return new Promise<RtspSession>((resolve, reject) => {
    const controller = openRtspStream({
      env,
      cameraId,
      video: video as unknown as MediaElementLike,
      readCodec: readAvcCodec,
      startupTimeoutMs: options.timeoutMs,
      clipRecorder: options.clipRecorder,
      onReady: () => resolve({ stop: controller.stop, state: controller.state }),
      onStartupError: (message) => reject(new Error(message)),
      onRuntimeError: (failure) => options.onRuntimeError?.(failure),
      onStateChange: (state) => options.onStateChange?.(state),
    });
    options.onSession?.({ stop: controller.stop, state: controller.state });
  });
}
