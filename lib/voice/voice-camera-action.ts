import { foldVietnamese } from './activation.ts';
import { parseMobileVoiceIntent } from '../../electron/mobile-voice-intent.ts';

export type VoicePtzIntent =
  | 'camera.pan_left' | 'camera.pan_right' | 'camera.tilt_up' | 'camera.tilt_down'
  | 'camera.stop' | 'camera.goto_home' | 'camera.goto_preset' | 'camera.zoom_in' | 'camera.zoom_out';
export type VoicePtzAmount = 'small' | 'medium' | 'large';
export type ParsedVoicePtzIntent = { intent: VoicePtzIntent | null; amount?: VoicePtzAmount; presetQuery?: string };
export type VoicePtzCapabilities = {
  ptz: boolean; pan: boolean; tilt: boolean; zoom: boolean; presets: boolean; stop: boolean; reason?: string;
};
export type VoicePtzPreset = { id: string; name: string };
export type VoicePtzAdapter = {
  pan(cameraId: string, direction: 'left' | 'right', amount: VoicePtzAmount): Promise<{ ok: boolean; error?: string }>;
  tilt(cameraId: string, direction: 'up' | 'down', amount: VoicePtzAmount): Promise<{ ok: boolean; error?: string }>;
  stop(cameraId: string): Promise<{ ok: boolean; error?: string }>;
  zoom(cameraId: string, direction: 'in' | 'out', amount: VoicePtzAmount): Promise<{ ok: boolean; error?: string }>;
  presets(cameraId: string): Promise<VoicePtzPreset[]>;
  gotoPreset(cameraId: string, presetId: string): Promise<{ ok: boolean; error?: string }>;
  gotoHome(cameraId: string): Promise<{ ok: boolean; error?: string }>;
};

export function parseVoicePtzIntent(transcript: string): ParsedVoicePtzIntent {
  const shared = parseMobileVoiceIntent(transcript);
  if (shared) return shared;
  const folded = foldVietnamese(transcript).replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(preset home)\b/.test(folded)) return { intent: 'camera.goto_home' };
  const preset = folded.match(/(?:ve|toi|den) (?:preset|vi tri)\s+(.+)$/);
  if (preset?.[1]) return { intent: 'camera.goto_preset', presetQuery: preset[1].trim() };
  return { intent: null };
}

export type VoiceCameraActionResult = { ok: boolean; spoken_response: string; display_response: string; error?: string };

export class VoiceCameraActionService {
  private readonly adapter?: VoicePtzAdapter;
  constructor(adapter?: VoicePtzAdapter) { this.adapter = adapter; }

  async execute(
    intent: VoicePtzIntent,
    params: { amount?: unknown; presetQuery?: unknown },
    context: { cameraId: string; permissions: { globalEnabled: boolean; cameraEnabled: boolean }; capabilities: VoicePtzCapabilities },
  ): Promise<VoiceCameraActionResult> {
    const fail = (error: string): VoiceCameraActionResult => ({ ok: false, spoken_response: error, display_response: error, error });
    if (!this.adapter) return fail('Điều khiển camera chỉ khả dụng trên ứng dụng desktop VisionAI.');
    if (intent === 'camera.stop') {
      try {
        const result = await this.adapter.stop(context.cameraId);
        return result.ok ? { ok: true, spoken_response: 'Đã dừng camera.', display_response: 'Đã dừng camera. (camera.stop)' } : fail(result.error || 'Không dừng được camera.');
      } catch (error) { return fail(error instanceof Error ? error.message : 'Không dừng được camera.'); }
    }
    if (!context.permissions.globalEnabled || !context.permissions.cameraEnabled) return fail('Điều khiển PTZ bằng giọng nói chưa được cấp quyền cho camera này.');
    if (!context.capabilities.ptz) return fail(context.capabilities.reason || 'Camera không hỗ trợ PTZ qua ONVIF.');

    const amountIntents: VoicePtzIntent[] = ['camera.pan_left', 'camera.pan_right', 'camera.tilt_up', 'camera.tilt_down', 'camera.zoom_in', 'camera.zoom_out'];
    let amount: VoicePtzAmount = 'medium';
    if (amountIntents.includes(intent)) {
      if (params.amount !== 'small' && params.amount !== 'medium' && params.amount !== 'large') return fail('Biên độ PTZ không hợp lệ.');
      amount = params.amount;
    }
    if (intent.startsWith('camera.pan_') && !context.capabilities.pan) return fail('Camera không hỗ trợ quay ngang qua ONVIF.');
    if (intent.startsWith('camera.tilt_') && !context.capabilities.tilt) return fail('Camera không hỗ trợ quay dọc qua ONVIF.');
    if (intent.startsWith('camera.zoom_') && !context.capabilities.zoom) return fail('Camera không hỗ trợ zoom qua ONVIF.');
    if (intent === 'camera.goto_preset' && !context.capabilities.presets) return fail('Camera không có preset ONVIF khả dụng.');

    try {
      let result: { ok: boolean; error?: string };
      if (intent === 'camera.pan_left' || intent === 'camera.pan_right') result = await this.adapter.pan(context.cameraId, intent.endsWith('left') ? 'left' : 'right', amount);
      else if (intent === 'camera.tilt_up' || intent === 'camera.tilt_down') result = await this.adapter.tilt(context.cameraId, intent.endsWith('up') ? 'up' : 'down', amount);
      else if (intent === 'camera.zoom_in' || intent === 'camera.zoom_out') result = await this.adapter.zoom(context.cameraId, intent.endsWith('in') ? 'in' : 'out', amount);
      else if (intent === 'camera.goto_home') result = await this.adapter.gotoHome(context.cameraId);
      else {
        if (typeof params.presetQuery !== 'string' || !params.presetQuery.trim()) return fail('Tên preset không hợp lệ.');
        const query = foldVietnamese(params.presetQuery.trim());
        const presets = await this.adapter.presets(context.cameraId);
        const matches = presets.filter((preset) => {
          const name = foldVietnamese(preset.name);
          return name.includes(query) || query.includes(name);
        });
        if (matches.length === 0) return fail('Không tìm thấy vị trí này trong danh sách preset của camera.');
        if (matches.length > 1) return fail(`Có nhiều vị trí phù hợp: ${matches.map((preset) => preset.name).join(', ')}. Hãy nói rõ hơn.`);
        result = await this.adapter.gotoPreset(context.cameraId, matches[0].id);
      }
      if (!result.ok) return fail(result.error || 'Camera không thực hiện được lệnh PTZ.');
      const spoken = 'Camera đã thực hiện lệnh.';
      return { ok: true, spoken_response: spoken, display_response: `${spoken} (${intent})` };
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'Camera không thực hiện được lệnh PTZ.');
    }
  }
}
