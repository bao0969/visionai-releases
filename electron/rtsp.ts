import { spawn, type ChildProcess } from 'node:child_process';
import type { WebContents } from 'electron';
import ffmpegStatic from 'ffmpeg-static';

/** Resolve the bundled FFmpeg. Inside a packaged app the binary lives in
 * app.asar.unpacked, and ffmpeg-static reports the asar path, so correct it. */
function ffmpegBinary() {
  const raw = ffmpegStatic as unknown as string | null;
  if (!raw) throw new Error('Không tìm thấy FFmpeg đi kèm ứng dụng.');
  return raw.replace('app.asar', 'app.asar.unpacked');
}

export type StreamHandle = { stop: () => void };

const sessions = new Map<string, ChildProcess>();

function args(url: string, transcode: boolean) {
  const input = [
    // TCP, because UDP loses packets on wifi and the artefacts that produces
    // read as motion to the detector - false alarms are worse than a few ms.
    '-rtsp_transport', 'tcp',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    // Give up rather than hang forever on a camera that stopped answering.
    '-stimeout', '5000000',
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
): StreamHandle {
  stopStream(id);

  const child = spawn(ffmpegBinary(), args(url, transcode), { windowsHide: true });
  sessions.set(id, child);

  const send = (channel: string, payload: unknown) => {
    if (!target.isDestroyed()) target.send(channel, payload);
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    // Copy out of the pooled Buffer: the structured clone that carries this to
    // the renderer is asynchronous, and Node may reuse the underlying memory.
    send('camera:data', { id, chunk: new Uint8Array(chunk) });
  });

  // FFmpeg writes progress to stderr, so only keep the tail for diagnosis
  // instead of forwarding every line into the renderer.
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2_000);
  });

  child.on('error', (error) => {
    sessions.delete(id);
    send('camera:error', { id, message: `Không chạy được FFmpeg: ${error.message}` });
  });

  child.on('close', (code) => {
    sessions.delete(id);
    if (code === 0 || code === null) return;
    // The last stderr line is almost always the real reason - wrong password,
    // unreachable host, unsupported transport - so surface it verbatim.
    const reason = stderrTail.trim().split('\n').pop() || `FFmpeg thoát với mã ${code}`;
    send('camera:error', { id, message: reason });
  });

  return { stop: () => stopStream(id) };
}

export function stopStream(id: string) {
  const child = sessions.get(id);
  if (!child) return;
  sessions.delete(id);
  child.stdout?.removeAllListeners();
  child.stderr?.removeAllListeners();
  child.kill('SIGKILL');
}

export function stopAllStreams() {
  for (const id of [...sessions.keys()]) stopStream(id);
}
