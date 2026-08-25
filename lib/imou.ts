import { createHash, randomUUID } from 'node:crypto';

type ImouResult<T> = {
  result?: { code?: string; msg?: string; data?: T };
};

type TokenData = { accessToken?: string; expireTime?: number };
type LiveData = { streams?: Array<{ hls?: string; streamId?: number; status?: string }> };

type CachedToken = { value: string; expiresAt: number };
let cachedToken: CachedToken | null = null;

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
  const response = await fetch(`${baseUrl}/openapi/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({
      system: { ver: '1.0', appId, sign, time, nonce },
      id: randomUUID(),
      params,
    }),
  });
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

export async function getImouLiveUrl() {
  const { deviceId } = config();
  const token = await getToken();
  const liveParams = { token, deviceId, channelId: '0' };
  const findStream = (data: LiveData) => (
    data.streams?.find((item) => item.streamId === 1 && item.hls?.startsWith('https://'))
    || data.streams?.find((item) => item.hls?.startsWith('https://'))
  );

  try {
    await callImou<Record<string, never>>(
      'bindDeviceLive',
      { ...liveParams, streamId: 1, liveMode: 'proxy' },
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
