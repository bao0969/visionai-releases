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
  return `Luồng camera gặp lỗi FFmpeg (mã ${code ?? 'không xác định'}).`;
}
