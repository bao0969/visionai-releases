import { createHash, randomUUID } from 'node:crypto';
import { redactedErrorMessage } from './redact.ts';

type ImouResult<T> = {
  result?: { code?: string; msg?: string; data?: T };
};

type TokenData = { accessToken?: string; expireTime?: number };
type LiveData = { streams?: Array<{ hls?: string; streamId?: number; status?: string }> };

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

export async function getImouLiveUrl() {
  const { deviceId } = config();
  const token = await getToken();
  const liveParams = { token, deviceId, channelId: '0' };
  const streamId = imouStreamId();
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
  return stream.hls;
}
