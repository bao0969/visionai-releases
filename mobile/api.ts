import * as SecureStore from 'expo-secure-store';

export type Camera = { id: string; name: string; source: 'rtsp' | 'onvif'; mobile_ptz_enabled: boolean };
export type Capabilities = { ptz: boolean; pan: boolean; tilt: boolean; zoom: boolean; stop: boolean; reason?: string };
export type GatewayConfig = { url: string; token: string };
export type CommandResult = { ok: boolean; intent?: string; transcript?: string; error?: string };

const CONFIG_KEY = 'visionai_mobile_gateway_v1';

export function normalizeGatewayUrl(raw: string) {
  const url = new URL(raw.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Địa chỉ máy VisionAI phải là HTTPS và không chứa mật khẩu.');
  }
  return url.origin;
}

export async function loadConfig(): Promise<GatewayConfig | null> {
  const stored = await SecureStore.getItemAsync(CONFIG_KEY);
  if (!stored) return null;
  try {
    const config = JSON.parse(stored) as GatewayConfig;
    return { url: normalizeGatewayUrl(config.url), token: config.token };
  } catch { return null; }
}

export async function saveConfig(config: GatewayConfig) {
  await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(config));
}

export async function request<T>(config: GatewayConfig, path: string, options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${config.url}${path}`, {
      method: options.method || 'GET',
      headers: { Authorization: `Bearer ${config.token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const body = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
  } finally { clearTimeout(timeout); }
}
