import { unsupportedCapabilities } from './camera-audio-adapter.ts';
import type { CameraAudioCapabilities } from './types.ts';

/** Web fallback. Real credential-aware probing runs on demand in Electron main. */
export async function probeCameraAudio(cameraId: string): Promise<CameraAudioCapabilities> {
  return unsupportedCapabilities(cameraId, 'Không có kết nối tới kho camera Electron; hãy chạy chẩn đoán trong ứng dụng desktop.');
}
