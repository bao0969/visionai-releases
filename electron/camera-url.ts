/**
 * What a camera address may be before anything is allowed to open it.
 *
 * The renderer that asks to add a camera is the remote web app. Before this
 * check ran first, `cameras:add` handed its URL straight to FFmpeg and only
 * refused a non-RTSP scheme when saving, after FFmpeg had already opened it: a
 * script on that origin could make the desktop fetch `http://` addresses on the
 * LAN or open `file:` paths, and read the answer back from the error class.
 *
 * No relative imports: this module is loaded directly by `node --test` as well
 * as compiled into dist/. See the note in electron/tsconfig.json.
 */

/** Every message here is fixed text: none of them may quote the address, which
 * carries the camera password. */
export const CAMERA_URL_INVALID = 'Địa chỉ camera không hợp lệ.';
export const CAMERA_URL_SCHEME = 'Địa chỉ camera phải bắt đầu bằng rtsp:// hoặc rtsps://';
export const CAMERA_URL_HOST = 'Địa chỉ camera thiếu tên máy hoặc IP.';
export const ONVIF_STREAM_INVALID = 'Camera ONVIF trả về địa chỉ RTSP không hợp lệ.';
export const ONVIF_STREAM_OTHER_HOST =
  'Camera ONVIF trả về luồng RTSP trên một máy khác với camera đã quét, nên VisionAI không gửi mật khẩu tới đó. Hãy thêm camera bằng địa chỉ RTSP thủ công nếu đây là cấu hình đúng.';

/**
 * Protocols FFmpeg may open for a camera input. The RTSP demuxer opens its
 * control and interleaved media connection over `tcp` (`-rtsp_transport tcp`),
 * `rtsps` adds `tls`, and `udp`/`rtp`/`srtp` cover a server that still answers
 * with UDP transport. `file`, `http`, `concat`, `subfile`, `data` and the rest
 * are absent, so even an address that slipped past `validateCameraUrl` cannot
 * read a local file or reach a web service from this machine.
 */
export const FFMPEG_INPUT_PROTOCOLS = 'rtsp,rtsps,tcp,tls,udp,rtp,srtp';

/** Input options; they must come before `-i` to apply to the camera input. */
export const FFMPEG_INPUT_PROTOCOL_ARGS: readonly string[] = Object.freeze(['-protocol_whitelist', FFMPEG_INPUT_PROTOCOLS]);

function isRtspScheme(protocol: string) {
  return protocol === 'rtsp:' || protocol === 'rtsps:';
}

/** The normalized address of an RTSP camera, or a fixed error. */
export function validateCameraUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error(CAMERA_URL_INVALID);
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(CAMERA_URL_INVALID);
  }
  if (!isRtspScheme(parsed.protocol)) throw new Error(CAMERA_URL_SCHEME);
  if (!parsed.hostname) throw new Error(CAMERA_URL_HOST);
  return parsed.toString();
}

function sameHost(a: string, b: string) {
  const clean = (value: string) => value.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return clean(a) !== '' && clean(a) === clean(b);
}

/**
 * The stream address an ONVIF device returned, checked before the operator's
 * username and password are written into it. The device decides this string; a
 * rogue responder to discovery could otherwise point it at another host, or at
 * `http://`, and have FFmpeg deliver the typed credentials there.
 */
export function validateOnvifStreamUri(raw: unknown, discoveredHost: string): URL {
  if (typeof raw !== 'string') throw new Error(ONVIF_STREAM_INVALID);
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(ONVIF_STREAM_INVALID);
  }
  if (!isRtspScheme(parsed.protocol) || !parsed.hostname) throw new Error(ONVIF_STREAM_INVALID);
  if (!sameHost(parsed.hostname, discoveredHost)) throw new Error(ONVIF_STREAM_OTHER_HOST);
  return parsed;
}

type CameraCredentials = {
  url?: string;
  onvifUsername?: string;
  onvifPassword?: string;
};

function decoded(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Every known secret of one camera, for `redactCredentials`. The URL's own
 * userinfo is included both as written and decoded, because device and library
 * text may quote either form. */
export function cameraSecrets(camera: CameraCredentials | undefined | null): string[] {
  if (!camera) return [];
  const secrets: string[] = [];
  if (camera.url) {
    secrets.push(camera.url);
    try {
      const parsed = new URL(camera.url);
      if (parsed.username) secrets.push(parsed.username, decoded(parsed.username));
      if (parsed.password) secrets.push(parsed.password, decoded(parsed.password));
    } catch {
      // Not a URL: the whole value above is still struck out.
    }
  }
  if (camera.onvifUsername) secrets.push(camera.onvifUsername);
  if (camera.onvifPassword) secrets.push(camera.onvifPassword);
  // Longest first, so a password that contains the username is struck whole.
  return [...new Set(secrets)].sort((a, b) => b.length - a.length);
}
