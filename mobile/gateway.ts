/**
 * Pure helpers for the VisionAI Desktop gateway. No native module is imported
 * here, so these run under `node --test` as well as in the app.
 */

/** Mobile access tokens are base64url and at least 32 characters. */
export const GATEWAY_TOKEN = /^[A-Za-z0-9_-]{32,}$/;

export function normalizeGatewayUrl(raw: string) {
  const url = new URL(raw.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Địa chỉ máy VisionAI phải là HTTPS và không chứa mật khẩu.');
  }
  return url.origin;
}

/** The view token inside an HLS URL the gateway handed out, or null for anything else. */
export function viewToken(videoUrl: string): string | null {
  return videoUrl.match(/\/hls\/([A-Za-z0-9_-]{32})\/live\.m3u8$/)?.[1] ?? null;
}
