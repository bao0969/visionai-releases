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

  child.on('error', (error: Error) => {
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

/** Whether a navigation ends the page that owns the camera streams. A full
 * reload, `location.replace('/login')` or a new URL never runs the page's own
 * stop, so FFmpeg stayed logged in to the camera and kept sending fragments to a
 * document that no longer listened. Only a new document in the main frame does
 * this: pushState/replaceState and fragment changes (the app router) keep the
 * same document, and an iframe navigating does not touch the top page. A blob:
 * URL is the dashboard saving a clip or export through `<a download>`, which
 * must never cost the operator the live stream they are saving from. */
export function navigationReplacesDocument(
  details: Readonly<{ isMainFrame: boolean; isSameDocument: boolean; url?: string }>,
) {
  if (!details.isMainFrame || details.isSameDocument) return false;
  return !/^blob:/i.test(details.url ?? '');
}

export function activeStreamIds() {
  return [...sessions.keys()].sort();
}

export function activeSessionId(id: string) {
  return sessions.get(id)?.sessionId;
}

/**
 * Remove camera credentials from text before it crosses out of the main process.
 *
 * Everything the renderer, a log line or a report ever sees about a failure is
 * text someone else wrote: FFmpeg echoes its input URL, Node's spawn errors
 * quote the command line, and the ONVIF library quotes the device it could not
 * authenticate against. An RTSP URL carries the camera password in its userinfo,
 * so all three routinely contain a working credential.
 *
 * Redacting the one password a test happened to use is not a fix. This works on
 * the shape of the secret, not its value, and takes known values as an extra
 * layer where the caller happens to have them.
 *
 * It lives in this module, rather than one of its own, because this is the only
 * non-test file `node --test` loads directly (see the note in
 * electron/tsconfig.json): it has to stay resolvable without a `.ts` specifier
 * under the CommonJS build and with one under the test config, which means no
 * relative imports of its own.
 */

/** Below this length, striking a value out corrupts unrelated text: a username
 * like "ad" would blank out every occurrence of those letters. */
const MIN_REDACTABLE_LENGTH = 4;

/**
 * `[^/\s]*@` deliberately runs to the LAST `@` before the path, so a password
 * containing an un-encoded `@` — invalid, but cameras accept it — does not leave
 * its tail behind. Percent-encoded passwords (`p%40ssword`) contain no literal
 * `@` and are covered by the same expression.
 */
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/gi;
/** Not only `?`/`&`: many DVR/NVR firmwares (XMEye, some Dahua OEMs) take the
 * login in the path, as `/user=admin&password=x&channel=1` or
 * `/user=admin_password=x_channel=1_stream=0.sdp`, so `/`, `;` and `_` start a
 * credential pair too. Over-striking an error message costs nothing. */
const SECRET_QUERY_PARAM =
  /((?:[?&;/_])(?:password|passwd|pwd|pass|token|auth|secret|key|apikey|api_key|access_token|user|username|login)=)[^&\s]*/gi;

export function redactCredentials(
  text: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = [],
): string {
  let redacted = text;
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= MIN_REDACTABLE_LENGTH) {
      redacted = redacted.split(secret).join('***');
      // Cameras are reached over URLs, so the value may arrive percent-encoded.
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) redacted = redacted.split(encoded).join('***');
    }
  }
  return redacted.replace(URL_USERINFO, '$1***@').replace(SECRET_QUERY_PARAM, '$1***');
}

/** The message of an unknown thrown value, with credentials removed. Falls back
 * to `fallback` rather than stringifying something never meant to be read. */
export function redactedErrorMessage(
  error: unknown,
  fallback: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = [],
): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  return redactCredentials(error.message, knownSecrets) || fallback;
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
