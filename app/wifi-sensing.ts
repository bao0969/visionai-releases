export type WifiActivity = 'still' | 'motion' | 'active' | 'unknown';

export type WifiSensingSample = {
  presence: boolean;
  motion: number;
  confidence: number;
  activity: WifiActivity;
  rssi: number | null;
  device: string;
  receivedAt: number;
  state?: string;
  signalVariance?: number;
  suddenMotion?: boolean;
};

export type WifiCameraFusion = {
  active: boolean;
  personPresent: boolean;
  cameraBlindSpot: boolean;
  highMotion: boolean;
  source: 'camera' | 'wifi' | 'combined' | 'none';
};

export const WIFI_SAMPLE_MAX_AGE_MS = 5_000;
const MAX_SERIAL_LINE_BYTES = 2_048;

function firstDefined(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

function normalizeBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value) && (value === 0 || value === 1)) return value === 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'present', 'occupied', 'someone'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'absent', 'empty', 'nobody'].includes(normalized)) return false;
  }
  return null;
}

function normalizeScore(value: unknown, fallback: number) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const numeric = typeof value === 'string' ? Number(value) : value;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric)) return fallback;
  if (numeric > 100) return fallback;
  const scaled = numeric > 1 ? numeric / 100 : numeric;
  return Math.min(1, Math.max(0, scaled));
}

export function appendBoundedSerialBuffer(current: string, chunk: string, maximumLength = 16_384) {
  const combined = current + chunk;
  if (combined.length <= maximumLength) return combined;
  const lastNewline = combined.lastIndexOf('\n');
  if (lastNewline < 0) return '';
  const tail = combined.slice(lastNewline + 1);
  return tail.length <= maximumLength ? tail : '';
}

function normalizeActivity(value: unknown, presence: boolean, motion: number): WifiActivity {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['still', 'stationary', 'quiet', 'idle'].includes(normalized)) return 'still';
    if (['motion', 'moving', 'walk', 'walking'].includes(normalized)) return 'motion';
    if (['active', 'running', 'violent', 'high'].includes(normalized)) return 'active';
  }
  if (!presence) return 'unknown';
  if (motion >= 0.70) return 'active';
  if (motion >= 0.25) return 'motion';
  return 'still';
}

export function parseWifiSensingLine(line: string, receivedAt = Date.now()): WifiSensingSample | null {
  const trimmed = line.trim();
  if (!trimmed || new TextEncoder().encode(trimmed).byteLength > MAX_SERIAL_LINE_BYTES) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

  const record = payload as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
  if (type && !['wifi_sensing', 'wifi-sensing', 'esp-radar', 'csi'].includes(type)) return null;

  const presence = normalizeBoolean(firstDefined(record, ['presence', 'human_presence', 'someone', 'occupied']));
  if (presence === null) return null;
  const rawMotion = firstDefined(record, ['motion', 'motion_score', 'activity_score']);
  const rawConfidence = firstDefined(record, ['confidence', 'presence_score', 'probability']);
  const motion = rawMotion === undefined ? (presence ? 0.15 : 0) : normalizeScore(rawMotion, 0);
  const confidence = rawConfidence === undefined ? (presence ? 0.70 : 0.60) : normalizeScore(rawConfidence, 0);
  const rssiValue = Number(firstDefined(record, ['rssi', 'wifi_rssi']));
  const rssi = Number.isFinite(rssiValue) && rssiValue >= -120 && rssiValue <= 0 ? rssiValue : null;
  const rawDevice = typeof record.device === 'string' ? record.device.trim() : 'ESP32 CSI';
  const device = rawDevice.replace(/[^\p{L}\p{N} ._:-]/gu, '').slice(0, 64) || 'ESP32 CSI';

  return {
    presence,
    motion,
    confidence,
    activity: normalizeActivity(record.activity, presence, motion),
    rssi,
    device,
    receivedAt,
  };
}

export function isWifiSampleFresh(
  sample: WifiSensingSample | null,
  now = Date.now(),
  maxAgeMs = WIFI_SAMPLE_MAX_AGE_MS,
) {
  return Boolean(sample && now >= sample.receivedAt && now - sample.receivedAt <= maxAgeMs);
}

export function fuseCameraWithWifi(
  cameraPersonCount: number,
  sample: WifiSensingSample | null,
  now = Date.now(),
): WifiCameraFusion {
  const cameraPresent = cameraPersonCount > 0;
  // The CSI engine's own presence decision is already thresholded against the
  // empty room, and it holds for 2 minutes after the last motion while its
  // per-report confidence falls to ~0. Requiring confidence as well made the
  // hint vanish while the engine still said PRESENCE. Lines from other sensors
  // carry no engine state and still need the confidence.
  const engineDecided = sample?.state === 'PRESENCE' || sample?.state === 'MOTION' || sample?.state === 'HIGH MOTION';
  const active = isWifiSampleFresh(sample, now) && Boolean(sample && (engineDecided || sample.confidence >= 0.45));
  const wifiPresent = active && Boolean(sample?.presence);
  const cameraBlindSpot = !cameraPresent && wifiPresent;
  const highMotion = wifiPresent && Boolean(sample && sample.confidence >= 0.65 && sample.motion >= 0.70);
  const source = cameraPresent && wifiPresent ? 'combined' : cameraPresent ? 'camera' : wifiPresent ? 'wifi' : 'none';
  return {
    active,
    personPresent: cameraPresent || wifiPresent,
    cameraBlindSpot,
    highMotion,
    source,
  };
}
