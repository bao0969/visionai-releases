import { Cam } from 'onvif';
import { readCameras, type StoredCamera } from './store';
import { PtzMovementSafety } from './ptz-movement-safety';
import { redactCredentials } from './stream-sessions';
import { cameraSecrets } from './camera-url';

export type PtzAmount = 'small' | 'medium' | 'large';
export type PtzPreset = { id: string; name: string };
export type PtzCapabilities = {
  camera_id: string;
  ptz: boolean;
  pan: boolean;
  tilt: boolean;
  zoom: boolean;
  presets: boolean;
  absolute_move: boolean;
  relative_move: boolean;
  continuous_move: boolean;
  stop: boolean;
  reason?: string;
};
export type PtzResult = { ok: boolean; error?: string };

type PtzClient = InstanceType<typeof Cam>;
type ClientFactory = (camera: StoredCamera) => PtzClient;

const oldCameraReason = 'Camera này chưa lưu thông tin kết nối ONVIF (được thêm trước khi có tính năng điều khiển PTZ, hoặc thêm qua RTSP thủ công không qua ONVIF).';

function envNumber(name: string, fallback: number, min: number, max: number) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export const VOICE_PTZ_SMALL_MOVE = envNumber('VOICE_PTZ_SMALL_MOVE', 0.15, 0, 1);
export const VOICE_PTZ_MEDIUM_MOVE = envNumber('VOICE_PTZ_MEDIUM_MOVE', 0.35, 0, 1);
export const VOICE_PTZ_LARGE_MOVE = envNumber('VOICE_PTZ_LARGE_MOVE', 0.6, 0, 1);
export const VOICE_PTZ_MAX_MOVE_MS = envNumber('VOICE_PTZ_MAX_MOVE_MS', 2_000, 100, 10_000);

const amounts: Record<PtzAmount, number> = {
  small: VOICE_PTZ_SMALL_MOVE,
  medium: VOICE_PTZ_MEDIUM_MOVE,
  large: VOICE_PTZ_LARGE_MOVE,
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error || 'Lỗi ONVIF không xác định.');
}

function hasRange(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const range = value as { min?: unknown; max?: unknown };
  return Number.isFinite(Number(range.min)) && Number.isFinite(Number(range.max));
}

function spacesFrom(value: unknown) {
  if (!value || typeof value !== 'object') return {} as Record<string, unknown>;
  const spaces = (value as { spaces?: unknown }).spaces;
  return spaces && typeof spaces === 'object' ? spaces as Record<string, unknown> : {};
}

function call(client: PtzClient, method: 'connect', argument?: never): Promise<void>;
function call(client: PtzClient, method: 'getConfigurationOptions', argument: string): Promise<unknown>;
function call(client: PtzClient, method: 'getPresets', argument?: never): Promise<unknown>;
function call(client: PtzClient, method: 'relativeMove' | 'continuousMove' | 'stop' | 'gotoPreset' | 'gotoHomePosition', argument: Record<string, unknown>): Promise<void>;
function call(client: PtzClient, method: string, argument?: string | Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const callback = (error: Error | null | undefined, result?: unknown) => error ? reject(error) : resolve(result);
    if (method === 'connect' || method === 'getPresets') {
      (client[method] as (cb: typeof callback) => void)(callback);
    } else {
      (client[method as keyof PtzClient] as unknown as (input: unknown, cb: typeof callback) => void)(argument, callback);
    }
  });
}

function normalizePresets(client: PtzClient, result: unknown): PtzPreset[] {
  const source = client.presets && Object.keys(client.presets).length
    ? client.presets
    : result && typeof result === 'object' ? result as Record<string, { $?: { token?: string }; name?: string }> : {};
  const found = new Map<string, PtzPreset>();
  for (const [key, preset] of Object.entries(source)) {
    const id = preset?.$?.token || key;
    if (!id) continue;
    found.set(id, { id, name: String(preset?.name || key || id) });
  }
  return [...found.values()];
}

export class PtzService {
  private readonly safety: PtzMovementSafety<PtzClient>;
  private readonly cameras: () => StoredCamera[];
  private readonly createClient: ClientFactory;

  constructor(
    cameras: () => StoredCamera[] = readCameras,
    createClient: ClientFactory = (camera) => new Cam({
      hostname: camera.onvifHost as string,
      port: camera.onvifPort,
      username: camera.onvifUsername || '',
      password: camera.onvifPassword || '',
      timeout: 12_000,
      autoconnect: false,
    }),
  ) {
    this.cameras = cameras;
    this.createClient = createClient;
    this.safety = new PtzMovementSafety(VOICE_PTZ_MAX_MOVE_MS, (cameraId, client) => this.stopClient(cameraId, client));
  }

  private camera(cameraId: string) {
    return this.cameras().find((camera) => camera.id === cameraId);
  }

  /**
   * A failure's text with this camera's URL, username and password struck out.
   * PTZ failures are returned, not thrown, so they never pass through the
   * rejection redaction in main.ts; and the text is the ONVIF library's or the
   * device's own (a SOAP fault reason is whatever the device chose to send).
   */
  private failure(cameraId: string, error: unknown) {
    let secrets: string[] = [];
    try {
      secrets = cameraSecrets(this.camera(cameraId));
    } catch {
      // The store could not be read; the shape-based redaction still applies.
    }
    return redactCredentials(errorMessage(error), secrets);
  }

  private async connect(cameraId: string) {
    const camera = this.camera(cameraId);
    if (!camera) throw new Error('Không tìm thấy camera đã chọn.');
    if (!camera.onvifHost || !camera.onvifPort) throw new Error(oldCameraReason);
    const client = this.createClient(camera);
    await call(client, 'connect');
    if (!client.activeSource?.profileToken || !client.activeSource.ptz?.token) {
      throw new Error('Camera không công bố cấu hình PTZ cho profile ONVIF đang dùng.');
    }
    return client;
  }

  async getPtzCapabilities(cameraId: string): Promise<PtzCapabilities> {
    const unsupported = (reason: string): PtzCapabilities => ({ camera_id: cameraId, ptz: false, pan: false, tilt: false, zoom: false,
      presets: false, absolute_move: false, relative_move: false, continuous_move: false, stop: false, reason });
    const camera = this.camera(cameraId);
    if (!camera) return unsupported('Không tìm thấy camera đã chọn.');
    if (!camera.onvifHost || !camera.onvifPort) return unsupported(oldCameraReason);
    try {
      const client = await this.connect(cameraId);
      const motion = await this.motionCapabilities(client);
      let presets = false;
      try { presets = normalizePresets(client, await call(client, 'getPresets')).length > 0; } catch { presets = false; }
      return { camera_id: cameraId, ...motion, ptz: motion.pan || motion.tilt || motion.zoom || presets, presets, stop: true };
    } catch (error) {
      return unsupported(`Không kết nối hoặc đọc được capability PTZ: ${this.failure(cameraId, error)}`);
    }
  }

  /** What the connected profile can move, read from its PTZ configuration options. */
  private async motionCapabilities(client: PtzClient) {
    const options = await call(client, 'getConfigurationOptions', client.activeSource?.ptz?.token as string);
    const spaces = spacesFrom(options);
    const absolute = spaces.absolute as Record<string, unknown> | undefined;
    const relative = spaces.relative as Record<string, unknown> | undefined;
    const continuous = spaces.continuous as Record<string, unknown> | undefined;
    return {
      pan: hasRange(absolute?.x) || hasRange(relative?.x) || hasRange(continuous?.x),
      tilt: hasRange(absolute?.y) || hasRange(relative?.y) || hasRange(continuous?.y),
      zoom: hasRange(absolute?.zoom) || hasRange(relative?.zoom) || hasRange(continuous?.zoom),
      absolute_move: Boolean(absolute && (hasRange(absolute.x) || hasRange(absolute.y) || hasRange(absolute.zoom))),
      relative_move: Boolean(relative && (hasRange(relative.x) || hasRange(relative.y) || hasRange(relative.zoom))),
      continuous_move: Boolean(continuous && (hasRange(continuous.x) || hasRange(continuous.y) || hasRange(continuous.zoom))),
    };
  }

  async getPresets(cameraId: string): Promise<PtzPreset[]> {
    const client = await this.connect(cameraId);
    return normalizePresets(client, await call(client, 'getPresets'));
  }

  private async stopClient(cameraId: string, client: PtzClient) {
    await call(client, 'stop', { profileToken: client.activeSource?.profileToken, panTilt: true, zoom: true });
    this.safety.remove(cameraId, client);
  }

  private async move(cameraId: string, amount: PtzAmount, vector: { x?: number; y?: number; zoom?: number }): Promise<PtzResult> {
    const magnitude = amounts[amount];
    if (!magnitude) return { ok: false, error: 'Biên độ PTZ không hợp lệ.' };
    let client: PtzClient | undefined;
    let moving = false;
    try {
      // One ONVIF session per move. The check used to connect once to read the
      // capabilities (and the presets, which a move never needs) and then
      // connect again to send the command: two full handshakes before the
      // camera started turning.
      const connected = await this.connect(cameraId);
      const capabilities = await this.motionCapabilities(connected);
      const zoomCommand = vector.zoom !== undefined;
      if (!capabilities.continuous_move) throw new Error('Camera không hỗ trợ continuous PTZ move.');
      if (zoomCommand && !capabilities.zoom) throw new Error('Camera không hỗ trợ zoom qua ONVIF.');
      if (vector.x !== undefined && !capabilities.pan) throw new Error('Camera không hỗ trợ pan qua ONVIF.');
      if (vector.y !== undefined && !capabilities.tilt) throw new Error('Camera không hỗ trợ tilt qua ONVIF.');
      client = connected;
      moving = true;
      await this.safety.replace(cameraId, client);
      await call(client, 'continuousMove', {
        profileToken: client.activeSource?.profileToken,
        x: (vector.x || 0) * magnitude,
        y: (vector.y || 0) * magnitude,
        zoom: (vector.zoom || 0) * magnitude,
        timeout: VOICE_PTZ_MAX_MOVE_MS,
        ...(zoomCommand ? { onlySendZoom: true } : { onlySendPanTilt: true }),
      });
      return { ok: true };
    } catch (error) {
      if (client && moving) await this.stopClient(cameraId, client).catch(() => {});
      return { ok: false, error: this.failure(cameraId, error) };
    }
  }

  panLeft(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { x: -1 }); }
  panRight(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { x: 1 }); }
  tiltUp(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { y: 1 }); }
  tiltDown(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { y: -1 }); }
  zoomIn(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { zoom: 1 }); }
  zoomOut(cameraId: string, amount: PtzAmount) { return this.move(cameraId, amount, { zoom: -1 }); }

  async stopPtz(cameraId: string): Promise<PtzResult> {
    try {
      await this.safety.stop(cameraId, () => this.connect(cameraId));
      return { ok: true };
    } catch (error) { return { ok: false, error: this.failure(cameraId, error) }; }
  }

  async gotoPreset(cameraId: string, presetId: string): Promise<PtzResult> {
    try {
      const presets = await this.getPresets(cameraId);
      if (!presets.some((preset) => preset.id === presetId)) throw new Error('Preset không nằm trong danh sách camera hiện tại.');
      const client = await this.connect(cameraId);
      await call(client, 'gotoPreset', { profileToken: client.activeSource?.profileToken, preset: presetId });
      return { ok: true };
    } catch (error) { return { ok: false, error: this.failure(cameraId, error) }; }
  }

  async gotoHome(cameraId: string): Promise<PtzResult> {
    try {
      const client = await this.connect(cameraId);
      await call(client, 'gotoHomePosition', { profileToken: client.activeSource?.profileToken });
      return { ok: true };
    } catch (error) { return { ok: false, error: this.failure(cameraId, error) }; }
  }

  stopAll() {
    this.safety.stopAll();
  }
}

export const ptzService = new PtzService();
export function getPtzCapabilities(camera: StoredCamera) { return new PtzService(() => [camera]).getPtzCapabilities(camera.id); }
