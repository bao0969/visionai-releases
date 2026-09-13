/**
 * Lifecycle bookkeeping for the FFmpeg children that feed the renderer.
 *
 * Deliberately free of any `electron`, `ffmpeg-static` or `node:child_process`
 * import so the restart/stop/failure behaviour can be driven by fakes in a plain
 * Node process — the bugs this file exists to prevent are all ordering bugs
 * between a dying child and its replacement, which is exactly what a real
 * camera cannot be made to reproduce on demand.
 */

/** Structural view of the pieces of a spawned FFmpeg this module touches.
 *
 * A real `ChildProcess` has to be assignable to this, so each member mirrors
 * Node's own signature instead of narrowing it. Narrowing a *parameter* is what
 * broke the first version: `kill(signal?: string)` looks harmless and is not
 * assignable from `ChildProcess.kill(signal?: number | NodeJS.Signals)` in either
 * direction — `string` is not one of the signal literals, and `number` is not a
 * string — so the structural type silently stopped accepting the thing it was
 * written to describe. Returning `unknown` is fine (anything is assignable to it);
 * it is only the inputs that must stay at least as wide as Node's.
 *
 * `NodeJS.Signals` is an ambient global from `@types/node`, so naming it here does
 * not give this module an import. That matters: staying free of `electron`,
 * `ffmpeg-static` and `node:child_process` is what lets the session lifecycle be
 * tested in a plain Node process. */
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

/** One live FFmpeg per camera id, tagged with the session that owns it.
 *
 * The tag is the fix for a restart bug that was silent and total: the map used
 * to hold bare children, and every child's `close`/`error` handler did an
 * unconditional `delete(id)`. Because a restart kills the previous child and
 * registers the new one synchronously, the dead child's close event always
 * arrived *after* the new registration — and deleted it. The new stream then had
 * no mapping at all, so stopping became a no-op, its FFmpeg was orphaned, and
 * the dying child's exit code was reported to the renderer as the new session's
 * failure.
 */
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

  /** Whether this child still owns the camera. False for a child we have
   * already replaced or killed, whose remaining events must change nothing. */
  const owns = () => sessions.get(id) === session;
  const send = (channel: string, payload: Record<string, unknown>) => {
    if (!target.isDestroyed()) target.send(channel, { ...payload, id, sessionId });
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    if (!owns()) return;
    // Copy out of the pooled Buffer: the structured clone that carries this to
    // the renderer is asynchronous, and Node may reuse the underlying memory.
    send('camera:data', { chunk: new Uint8Array(chunk) });
  });

  // FFmpeg writes progress to stderr, so only keep the tail for diagnosis
  // instead of forwarding every line into the renderer.
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Uint8Array) => {
    stderrTail = `${stderrTail}${new TextDecoder().decode(chunk)}`.slice(-2_000);
  });

  child.on('error', (error: Error) => {
    if (!owns()) return;
    sessions.delete(id);
    send('camera:error', { message: `Không chạy được FFmpeg: ${error.message}` });
  });

  child.on('close', (code: number | null) => {
    if (!owns()) return;
    sessions.delete(id);
    if (session.stopping) return;
    // A clean exit is not good news for a stream that is supposed to have no
    // end: the camera stopped feeding us. Staying silent here (what the old code
    // did for code 0/null) left the renderer showing a frozen last frame with
    // no indication that anything had gone wrong.
    if (code === 0 || code === null) {
      send('camera:error', { message: 'Camera đã ngừng gửi dữ liệu.' });
      return;
    }
    // Same treatment as the pre-flight test. A camera that drops mid-session is
    // exactly when a readable reason matters most, and reading the last line
    // here would surface FFmpeg's summary instead of the cause.
    send('camera:error', { message: describeFailure(stderrTail, code) });
  });

  return { stop: () => stopStreamSession(id), sessionId };
}

/** Idempotent: an unknown id, or a second call for the same one, does nothing.
 * Detaching the listeners before the kill is what keeps the resulting exit from
 * being reported to the renderer as a camera failure. */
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

/** Diagnostics and tests: camera ids with a live FFmpeg right now. */
export function activeStreamIds() {
  return [...sessions.keys()].sort();
}

export function activeSessionId(id: string) {
  return sessions.get(id)?.sessionId;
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
