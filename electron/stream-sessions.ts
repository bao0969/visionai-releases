/**
 * Lifecycle bookkeeping for the FFmpeg children that feed the renderer.
 *
 * Deliberately free of any `electron`, `ffmpeg-static` or `node:child_process`
 * import so the restart/stop/failure behaviour can be driven by fakes in a plain
 * Node process — the bugs this file exists to prevent are all ordering bugs
 * between a dying child and its replacement, which is exactly what a real
 * camera cannot be made to reproduce on demand.
 */

/** Structural view of the pieces of a spawned FFmpeg this module touches. */
export type StreamProcess = {
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown; removeAllListeners(): unknown } | null;
  stderr: { on(event: 'data', listener: (chunk: Uint8Array) => void): unknown; removeAllListeners(): unknown } | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  removeAllListeners(): unknown;
  kill(signal?: number | NodeJS.Signals): unknown;
};

/** Structural view of an Electron WebContents. */
export type StreamTarget = {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
};

export type SpawnStream = (args: readonly string[]) => StreamProcess;
export type StreamHandle = { stop: () => void; sessionId: string };
type StreamSession = { child: StreamProcess; sessionId: string; stopping: boolean };

const sessions = new Map<string, StreamSession>();
let sessionCounter = 0;

export function startStreamSession(
  id: string,
  args: readonly string[],
  target: StreamTarget,
  spawnStream: SpawnStream,
): StreamHandle {
  stopStreamSession(id);

  const child = spawnStream(args);
  sessionCounter += 1;
  const sessionId = `${id}#${sessionCounter}`;
  const session: StreamSession = { child, sessionId, stopping: false };
  sessions.set(id, session);

  const owns = () => sessions.get(id) === session;
  const send = (channel: string, payload: Record<string, unknown>) => {
    if (!target.isDestroyed()) target.send(channel, { ...payload, id, sessionId });
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    if (!owns()) return;
    send('camera:data', { chunk: new Uint8Array(chunk) });
  });

  // Keep stderr only in main-process memory long enough to classify a failure.
  // It can contain the complete RTSP input URL, including camera credentials,
  // so it must never be forwarded verbatim to the renderer or persisted.
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Uint8Array) => {
    stderrTail = `${stderrTail}${new TextDecoder().decode(chunk)}`.slice(-2_000);
  });

  child.on('error', () => {
    if (!owns()) return;
    sessions.delete(id);
    // The renderer gets a fixed string: a message assembled from someone else's
    // text cannot leak if it is never assembled. The detail is still worth
    // having, so it goes to the process log with the credentials struck out —
    // a spawn failure quotes the command line, and the command holds the URL.
    console.warn('[camera] không khởi động được FFmpeg.', redactCredentials(error.message));
    send('camera:error', { message: 'Không khởi động được bộ xử lý luồng camera.' });
  });

  child.on('close', (code: number | null) => {
    if (!owns()) return;
    sessions.delete(id);
    if (session.stopping) return;
    if (code === 0 || code === null) {
      send('camera:error', { message: 'Camera đã ngừng gửi dữ liệu.' });
      return;
    }
    send('camera:error', { message: describeFailure(stderrTail, code) });
  });

  return { stop: () => stopStreamSession(id), sessionId };
}

export function stopStreamSession(id: string) {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  session.stopping = true;
  session.child.stdout?.removeAllListeners();
  session.child.stderr?.removeAllListeners();
  session.child.removeAllListeners();
  session.child.kill('SIGKILL');
}

export function stopAllStreamSessions() {
  for (const id of [...sessions.keys()]) stopStreamSession(id);
}

export function activeStreamIds() {
  return [...sessions.keys()].sort();
}

export function activeSessionId(id: string) {
  return sessions.get(id)?.sessionId;
}

/**
 * Strip camera credentials out of text that is about to leave the main process.
 *
 * FFmpeg echoes the input URL in its diagnostics, and an RTSP URL carries the
 * camera password in its userinfo: `rtsp://admin:hunter2@10.0.0.5:554/live`.
 * Node's spawn errors quote the command line for the same reason. Anything built
 * from either and handed to the renderer puts that password on screen, into
 * screenshots and into whatever the operator pastes into a bug report.
 *
 * Applied at the boundary rather than at each call site, because the leak is in
 * the text itself and every future message built from FFmpeg output would have
 * to remember.
 */
export function redactCredentials(text: string): string {
  return text
    // scheme://user:pass@host and scheme://user@host
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi, '$1***@')
    // ?password=… &token=… and the usual spellings
    .replace(/((?:[?&])(?:password|passwd|pwd|pass|token|auth|secret|key)=)[^&\s]*/gi, '$1***');
}

/**
 * Turn FFmpeg output into a fixed operator-facing error. FFmpeg often repeats
 * the entire input URI in stderr. Returning a raw fallback line would therefore
 * leak camera credentials into renderer DevTools and error reports.
 */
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
  // No fallback to FFmpeg's own words. Redacting them was the previous approach
  // here and it is strictly weaker: it stays correct only while the pattern list
  // keeps up with every way a URL can be written. The classifications above are
  // what an operator can act on; anything else is a code and a log line.
  return `Luồng camera gặp lỗi FFmpeg (mã ${code ?? 'không xác định'}).`;
}
