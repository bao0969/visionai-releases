import { spawn, type ChildProcess } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { redactedErrorMessage } from './stream-sessions';
import { FFMPEG_INPUT_PROTOCOL_ARGS } from './camera-url';

export type CameraAudioProbeResult = {
  camera_id: string; reachable: boolean; authenticated: boolean; audio_input_supported: boolean;
  codec: string | null; sample_rate: number | null; channel_count: number | null; rtsp_audio_available: boolean;
  talkback_supported: boolean; talkback_protocol: string | null;
  speaker_test: 'not_run' | 'success' | 'failed' | 'unsupported'; probed_at: string; probe_note: string;
};

function ffmpegBinary() {
  const raw = ffmpegStatic as unknown as string | null;
  if (!raw) throw new Error('Không tìm thấy FFmpeg đi kèm ứng dụng.');
  return raw.replace('app.asar', 'app.asar.unpacked');
}

/** Probe stream metadata only. This is separate from rtsp.ts so its video-only
 * `-an` pipeline remains unchanged. */
export function probeRtspAudio(cameraId: string, url: string, timeoutMs = 12_000): Promise<CameraAudioProbeResult> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ['-hide_banner', '-loglevel', 'info', '-rtsp_transport', 'tcp',
      '-timeout', '8000000', ...FFMPEG_INPUT_PROTOCOL_ARGS, '-i', url, '-map', '0:a:0?', '-t', '0.1', '-f', 'null', '-'], { windowsHide: true });
    let stderr = '';
    let settled = false;
    const finish = (partial: Partial<CameraAudioProbeResult>, note: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      const audio = /Audio:\s*([^,\s]+)(?:[^,]*),\s*(\d+)\s*Hz,\s*([^,\r\n]+)/i.exec(stderr);
      const channelsText = audio?.[3]?.toLowerCase() || '';
      resolve({ camera_id: cameraId, reachable: false, authenticated: false, audio_input_supported: Boolean(audio),
        codec: audio?.[1] || null, sample_rate: audio ? Number(audio[2]) : null,
        channel_count: audio ? (/stereo/.test(channelsText) ? 2 : /mono/.test(channelsText) ? 1 : null) : null,
        rtsp_audio_available: Boolean(audio), talkback_supported: false, talkback_protocol: null,
        speaker_test: 'unsupported', probed_at: new Date().toISOString(), probe_note: note, ...partial });
    };
    child.stderr?.on('data', (chunk: Uint8Array) => { stderr = `${stderr}${new TextDecoder().decode(chunk)}`.slice(-20_000); });
    // probe_note is returned to the renderer, and a spawn error quotes the
    // command line, which holds the RTSP URL.
    child.on('error', (error) => finish({}, `Không chạy được FFmpeg: ${redactedErrorMessage(
      error,
      'lỗi khởi chạy',
      [url],
    )}`));
    child.on('close', () => {
      const unauthorized = /401|unauthorized/i.test(stderr);
      const reachable = !/timed out|no route|connection refused|error number -138/i.test(stderr);
      const audio = /Audio:\s*/i.test(stderr);
      const note = unauthorized ? 'Camera từ chối thông tin đăng nhập.' : audio
        ? 'Đã phát hiện track audio RTSP. Talkback chưa được xác thực trên camera thật.'
        : 'Luồng RTSP không công bố track audio; talkback chưa được xác thực.';
      finish({ reachable, authenticated: reachable && !unauthorized, audio_input_supported: audio, rtsp_audio_available: audio }, note);
    });
    const timer = setTimeout(() => finish({}, 'Probe RTSP audio quá thời gian chờ.'), timeoutMs);
  });
}

export type AudioExtractionHandle = { process: ChildProcess; stop(): void };

/** Opt-in PCM extraction. It never shares flags or process state with video streaming. */
export function startAudioExtraction(url: string, onChunk: (chunk: Uint8Array) => void): AudioExtractionHandle {
  const child = spawn(ffmpegBinary(), ['-hide_banner', '-loglevel', 'warning', '-rtsp_transport', 'tcp',
    '-timeout', '8000000', ...FFMPEG_INPUT_PROTOCOL_ARGS, '-i', url, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
  child.stdout?.on('data', (chunk: Buffer) => onChunk(new Uint8Array(chunk)));
  return { process: child, stop: () => { child.stdout?.removeAllListeners(); if (child.exitCode === null) child.kill('SIGKILL'); } };
}
