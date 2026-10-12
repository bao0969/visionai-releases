import { createHash, randomUUID } from 'node:crypto';
import { redactedErrorMessage } from './redact.ts';

type ImouResult<T> = {
  result?: { code?: string; msg?: string; data?: T };
};

type TokenData = { accessToken?: string; expireTime?: number };
type LiveData = { streams?: Array<{ hls?: string; streamId?: number; status?: string }> };
type OnlineData = { onLine?: string };

type CachedToken = { value: string; expiresAt: number };
let cachedToken: CachedToken | null = null;

// Well inside a serverless function's own limit, so a stalled call surfaces as
// a readable message instead of the platform killing the request first.
const IMOU_API_TIMEOUT_MS = 8_000;

// easy4ip.com carries the OpenAPI itself, and Imou hands out media on all four
// of these depending on which node answers the bind.
const allowedMediaHosts = ['easy4ip.com', 'easy4ipcloud.com', 'imoulife.com', 'lechange.com'];

/** Gate for every URL the media proxy is willing to fetch on the server's
 * behalf. The point is to stop the proxy being aimed at anything that is not
 * Imou; HTTPS plus an exact suffix match on the host already does that, since
 * reaching an internal service through it would mean controlling DNS for an
 * Imou domain. Port is deliberately not constrained: Imou answers on 443, 7080,
 * 8890 and others depending on the node, and pinning the list to whichever
 * ports happened to appear during testing is what kept taking live view down. */
export function validateImouMediaUrl(rawUrl: string) {
  const url = new URL(rawUrl);
  const hostname = url.hostname.toLowerCase();
  const allowed = allowedMediaHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('URL media Imou phải là HTTPS và không kèm thông tin đăng nhập.');
  }
  if (!allowed) {
    // Naming the host matters: without it every rejection reaches the browser
    // as an opaque 502 and the only way to learn the cause is to guess.
    throw new Error(`Imou trả về media trên miền không được phép: ${url.host}`);
  }
  return url;
}

/** A media or master playlist that names at least one segment or variant. */
export function playlistHasMedia(playlist: string): boolean {
  return playlist.split(/\r?\n/).some((line) => {
    const value = line.trim();
    return value !== '' && !value.startsWith('#');
  });
}

function config() {
  const appId = process.env.IMOU_APP_ID;
  const appSecret = process.env.IMOU_APP_SECRET;
  const deviceId = process.env.IMOU_DEVICE_ID;
  const baseUrl = process.env.IMOU_API_BASE;
  if (!appId || !appSecret || !deviceId || !baseUrl) {
    throw new Error('Chưa cấu hình đầy đủ biến môi trường Imou trên máy chủ.');
  }
  if (!/^https:\/\/openapi-[a-z-]+\.easy4ip\.com(?::\d+)?$/i.test(baseUrl)) {
    throw new Error('IMOU_API_BASE không hợp lệ.');
  }
  return { appId, appSecret, deviceId, baseUrl: baseUrl.replace(/\/$/, '') };
}

async function callImou<T>(method: string, params: Record<string, unknown>, requireData = true) {
  const { appId, appSecret, baseUrl } = config();
  const time = Math.floor(Date.now() / 1000);
  const nonce = randomUUID();
  const original = `time:${time},nonce:${nonce},appSecret:${appSecret}`;
  const sign = createHash('md5').update(original, 'utf8').digest('hex');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/openapi/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      // getImouLiveUrl chains three of these calls, and none of them carried a
      // deadline. An Imou endpoint that accepts the connection and then stalls
      // would hang "Bật camera" with no error at all until the platform timed
      // the function out, which reads to the operator as a frozen app.
      signal: AbortSignal.timeout(IMOU_API_TIMEOUT_MS),
      body: JSON.stringify({
        system: { ver: '1.0', appId, sign, time, nonce },
        id: randomUUID(),
        params,
      }),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    if (timedOut) throw new Error(`Imou Cloud không phản hồi sau ${IMOU_API_TIMEOUT_MS / 1000}s (${method}).`);
    // A fetch rejection can quote the request, and a signed Imou request carries
    // the app id and signature.
    throw new Error(
      `Không gọi được Imou Cloud (${method}): `
      + `${redactedErrorMessage(error, 'lỗi mạng', [process.env.IMOU_APP_SECRET, process.env.IMOU_APP_ID])}.`,
    );
  }
  if (!response.ok) throw new Error(`Imou Cloud không phản hồi (${response.status}).`);
  const payload = await response.json() as ImouResult<T>;
  if (payload.result?.code !== '0' || (requireData && !payload.result.data)) {
    throw new Error(payload.result?.msg || 'Imou Cloud từ chối yêu cầu.');
  }
  return (payload.result.data || {}) as T;
}

async function getToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const data = await callImou<TokenData>('accessToken', {});
  if (!data.accessToken) throw new Error('Imou Cloud không trả về access token.');
  const lifetimeMs = Math.max(60_000, Math.min((data.expireTime || 86_400) * 1000, 2 * 24 * 60 * 60 * 1000));
  cachedToken = { value: data.accessToken, expiresAt: Date.now() + lifetimeMs };
  return data.accessToken;
}

/** Imou's `deviceOnline` values. "4" is a battery camera asleep. */
export type ImouDeviceState = 'online' | 'offline' | 'dormant' | 'unknown';

export function imouDeviceState(onLine: unknown): ImouDeviceState {
  if (onLine === '1' || onLine === 1) return 'online';
  if (onLine === '0' || onLine === 0) return 'offline';
  if (onLine === '4' || onLine === 4) return 'dormant';
  return 'unknown';
}

/** The camera itself cannot stream, as opposed to the cloud or our config failing. */
export class ImouCameraUnavailableError extends Error {
  readonly state: 'offline' | 'dormant';

  constructor(state: 'offline' | 'dormant') {
    super(state === 'offline'
      ? 'Camera Imou đang offline: kiểm tra nguồn điện và Wi-Fi của camera, rồi bật lại.'
      : 'Camera Imou đang ở chế độ ngủ: đánh thức camera trong ứng dụng Imou Life, rồi bật lại.');
    this.name = 'ImouCameraUnavailableError';
    this.state = state;
  }
}

/** One operator sentence per failure kind. Vendor text stays in the server log:
 * it can carry account or device details, and the operator cannot act on it. */
export function imouOperatorMessage(reason: unknown): string {
  if (reason instanceof ImouCameraUnavailableError) return reason.message;
  const message = reason instanceof Error ? reason.message : '';
  if (/Chưa cấu hình|IMOU_API_BASE/.test(message)) {
    return 'Máy chủ chưa cấu hình đầy đủ camera Imou.';
  }
  if (/không phản hồi|Không gọi được/.test(message)) {
    return 'Imou Cloud không phản hồi. Thử lại sau ít phút.';
  }
  return 'Không thể kết nối Imou Cloud. Kiểm tra cấu hình camera trên máy chủ.';
}

/** Imou's stream ids: 0 is the main (HD) stream, 1 the sub (SD) stream.
 *
 * SD (640x480 on the deployed camera) stays the default. HD gives the knife
 * scan's person crops real pixels, but it is opt-in with
 * `IMOU_STREAM_QUALITY=hd` because nothing about it has been measured on this
 * camera: every segment is proxied through /api/imou/media (several times the
 * transfer), and a main stream encoded as H.265 will not play in most
 * browsers. */
export function imouStreamId(quality = process.env.IMOU_STREAM_QUALITY): 0 | 1 {
  return quality?.trim().toLowerCase() === 'hd' ? 0 : 1;
}

export type ImouStreamQuality = 'hd' | 'sd';

/** The stream id to bind. A browser that could not decode HD asks for `sd`,
 * which wins over the server's `IMOU_STREAM_QUALITY`; nothing can ask for HD
 * when the server has not opted in. */
export function requestedImouStreamId(forced: string | null | undefined, configured = process.env.IMOU_STREAM_QUALITY): 0 | 1 {
  return forced === 'sd' ? 1 : imouStreamId(configured);
}

export async function getImouLiveUrl(forced?: string | null): Promise<{ url: string; quality: ImouStreamQuality }> {
  const { deviceId } = config();
  const token = await getToken();
  const liveParams = { token, deviceId, channelId: '0' };

  // Imou hands out a live URL for a camera that is unplugged or off Wi-Fi; the
  // player then gets a playlist with no segments and the dashboard can only say
  // the stream stalled. Asking first turns that into the actual reason. The
  // check is advisory: if it fails or answers something unknown, carry on.
  let state: ImouDeviceState = 'unknown';
  try {
    state = imouDeviceState((await callImou<OnlineData>('deviceOnline', { token, deviceId })).onLine);
  } catch {
    state = 'unknown';
  }
  if (state === 'offline' || state === 'dormant') throw new ImouCameraUnavailableError(state);
  const streamId = requestedImouStreamId(forced);
  const findStream = (data: LiveData) => (
    data.streams?.find((item) => item.streamId === streamId && item.hls?.startsWith('https://'))
    || data.streams?.find((item) => item.hls?.startsWith('https://'))
  );

  try {
    await callImou<Record<string, never>>(
      'bindDeviceLive',
      { ...liveParams, streamId, liveMode: 'proxy' },
      false,
    );
  } catch (error) {
    // Reuse an existing cloud-live stream. Imou reports this valid state as an
    // API error when bindDeviceLive is called more than once.
    if (!(error instanceof Error) || !/video live exists/i.test(error.message)) throw error;
  }

  const data = await callImou<LiveData>('getLiveStreamInfo', liveParams);
  const stream = findStream(data);
  if (!stream?.hls) throw new Error('Không lấy được đường dẫn xem trực tiếp từ Imou Cloud.');
  // findStream falls back to any stream, so report the one actually served.
  return { url: stream.hls, quality: stream.streamId === 0 ? 'hd' : 'sd' };
}
