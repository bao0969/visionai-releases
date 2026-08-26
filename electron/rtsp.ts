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
  child.stderr?.on('data', (chunk: Uint8Array) => {
    stderrTail = `${stderrTail}${new TextDecoder().decode(chunk)}`.slice(-2_000);
  });

  child.on('error', (error) => {
    sessions.delete(id);
    send('camera:error', { id, message: `Không chạy được FFmpeg: ${error.message}` });
  });

  child.on('close', (code) => {
    sessions.delete(id);
    if (code === 0 || code === null) return;
    // Same treatment as the pre-flight test. A camera that drops mid-session
    // is exactly when a readable reason matters most, and reading the last
    // line here would surface FFmpeg's summary instead of the cause.
    send('camera:error', { id, message: describeFailure(stderrTail, code) });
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

/** Turn FFmpeg's output into something an operator can act on. The last line
 * is the wrong thing to show: FFmpeg ends with a summary like "Error opening
 * input files: Error number -138 occurred" while the line that says what
 * actually went wrong came earlier. Match the causes worth naming, and only
 * fall back to raw output when none of them fit. */
export function describeFailure(stderr: string, code: number | null) {
  if (/401|[Uu]nauthorized/.test(stderr)) {
    return 'Sai tên đăng nhập hoặc mật khẩu camera.';
  }
  if (/404|Not Found/.test(stderr)) {
    return 'Camera từ chối đường dẫn luồng. Kiểm tra lại phần channel/subtype trong địa chỉ.';
  }
  if (/Connection refused/i.test(stderr)) {
    return 'Camera từ chối kết nối. Nhiều khả năng RTSP đang tắt hoặc sai cổng.';
  }
  if (/Connection to tcp|timed out|Error number -138|No route to host/i.test(stderr)) {
    return 'Không liên lạc được với camera. Kiểm tra địa chỉ IP, dây mạng và xem camera đã bật chưa.';
  }
  if (/Protocol not found|Invalid data found/i.test(stderr)) {
    return 'Địa chỉ không phải luồng RTSP hợp lệ.';
  }
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // Prefer a line that names a cause over FFmpeg's closing summary.
  const detail = lines.find((line) => /error|fail|refus|denied/i.test(line) && !/^Error opening input files/i.test(line));
  return detail || lines.at(-1) || `FFmpeg thoát với mã ${code}`;
}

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
    child.on('error', (error) => finish({ ok: false, error: `Không chạy được FFmpeg: ${error.message}` }));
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
