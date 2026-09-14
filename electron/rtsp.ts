import { spawn } from 'node:child_process';
import type { WebContents } from 'electron';
import ffmpegStatic from 'ffmpeg-static';
import {
  activeSessionId,
  activeStreamIds,
  describeFailure,
  redactCredentials,
  startStreamSession,
  stopAllStreamSessions,
  stopStreamSession,
  type StreamHandle,
  type StreamProcess,
} from './stream-sessions';

// The session lifecycle itself lives in ./stream-sessions so it can be tested
// without Electron or FFmpeg on the machine; re-exported here because that is
// where main.ts and selftest.cjs already look for it.
export {
  activeSessionId,
  activeStreamIds,
  describeFailure,
  redactCredentials,
  stopAllStreamSessions as stopAllStreams,
  stopStreamSession as stopStream,
};
export type { StreamHandle, StreamProcess, StreamTarget } from './stream-sessions';

/** Resolve the bundled FFmpeg. Inside a packaged app the binary lives in
 * app.asar.unpacked, and ffmpeg-static reports the asar path, so correct it. */
function ffmpegBinary() {
  const raw = ffmpegStatic as unknown as string | null;
  if (!raw) throw new Error('Không tìm thấy FFmpeg đi kèm ứng dụng.');
  return raw.replace('app.asar', 'app.asar.unpacked');
}

export type CameraTestResult = {
  ok: boolean;
  codec?: 'h264' | 'h265' | 'unknown';
  needsTranscode?: boolean;
  error?: string;
};

export function args(url: string, transcode: boolean) {
  const input = [
    // TCP, because UDP loses packets on wifi and the artefacts that produces
    // read as motion to the detector - false alarms are worse than a few ms.
    '-rtsp_transport', 'tcp',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    // Give up rather than hang forever on a camera that stopped answering.
    // The flag is -timeout, not -stimeout: FFmpeg dropped the old spelling and
    // the bundled 6.1 build rejects it outright, which failed every start
    // before a single packet was read.
    '-timeout', '5000000',
    '-i', url,
    '-an',
  ];

  // Copying costs no CPU and is the whole reason this is cheap enough to run
  // several cameras at once. Latency then equals the camera's keyframe
  // interval, so a camera set to a 1 second GOP lands near a second; HEVC has
  // to be re-encoded because Chromium cannot decode it.
  const video = transcode
    ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30']
    : ['-c:v', 'copy'];

  return [
    ...input,
    ...video,
    '-f', 'mp4',
    // empty_moov + default_base_moof make the output playable from the first
    // byte, which is what lets Media Source Extensions append it as it arrives
    // instead of waiting for a complete file that never ends.
    '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
    'pipe:1',
  ];
}

/** Start one camera and push fragmented MP4 to the renderer as it arrives.
 * Returns a handle rather than a promise: the stream has no natural end, and
 * the caller needs a way to stop it, not a value to wait for. */
export function startStream(
  id: string,
  url: string,
  transcode: boolean,
  target: WebContents,
  spawnStream: (commandArgs: readonly string[]) => StreamProcess = spawnFfmpeg,
): StreamHandle {
  return startStreamSession(id, args(url, transcode), target, spawnStream);
}

const spawnFfmpeg = (commandArgs: readonly string[]): StreamProcess =>
  spawn(ffmpegBinary(), [...commandArgs], { windowsHide: true });


/** Open one frame before the operator starts AI. This separates network,
 * password and codec failures from model-loading failures. */
export function testStream(url: string, timeoutMs = 12_000): Promise<CameraTestResult> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'info',
      '-rtsp_transport', 'tcp',
      '-timeout', '8000000',
      '-i', url,
      '-frames:v', '1', '-an', '-f', 'null', '-',
    ], { windowsHide: true });
    let stderr = '';
    let settled = false;

    const finish = (result: CameraTestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      resolve(result);
    };

    child.stderr?.on('data', (chunk: Uint8Array) => {
      stderr = `${stderr}${new TextDecoder().decode(chunk)}`.slice(-8_000);
    });
    // The message quotes the command line, which holds the camera password.
    child.on('error', (error) => finish({
      ok: false,
      error: `Không chạy được FFmpeg: ${redactCredentials(error.message)}`,
    }));
    child.on('close', (code) => {
      if (settled) return;
      const h265 = /Video:\s*(hevc|h265)/i.test(stderr);
      const h264 = /Video:\s*h264/i.test(stderr);
      if (code === 0) {
        finish({ ok: true, codec: h265 ? 'h265' : h264 ? 'h264' : 'unknown', needsTranscode: h265 });
        return;
      }
      finish({ ok: false, error: describeFailure(stderr, code) });
    });
    const timer = setTimeout(() => finish({ ok: false, error: 'Camera không phản hồi sau 12 giây.' }), timeoutMs);
  });
}
