import type { VideoSource } from './camera-source.ts';
import { isWasmMemoryRefusal } from './apple-mobile.ts';

export type CameraStartFailure = Readonly<{
  error: string;
  headline: string;
  detail: string;
  loadingText: string;
}>;

function failureMessage(reason: unknown) {
  const raw = reason instanceof Error ? reason.message : String(reason || '');
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 320) : 'Không thể mở camera hoặc tải model.';
}

/** Turn low-level browser/runtime failures into an actionable operator state.
 * The short original message remains visible, but stack traces and unbounded
 * vendor responses never reach the dashboard. */
export function describeCameraStartFailure(reason: unknown, source: VideoSource): CameraStartFailure {
  const message = failureMessage(reason);
  const searchable = `${reason instanceof Error ? reason.name : ''} ${message}`.toLowerCase();
  if (/permission|notallowed|securityerror/.test(searchable)) {
    return {
      error: 'Bạn chưa cho phép sử dụng camera. Hãy mở quyền camera trên thanh địa chỉ rồi thử lại.',
      headline: 'Camera chưa được cấp quyền',
      detail: 'Cho phép quyền camera cho trang này, sau đó nhấn Bật camera lần nữa.',
      loadingText: 'Camera đã dừng · đang chờ quyền truy cập',
    };
  }
  if (isWasmMemoryRefusal(reason)) {
    // Safari keeps WebAssembly memory reserved across reloads, so reloading the
    // page is not enough; the browser itself has to be restarted.
    return {
      error: 'Trình duyệt từ chối cấp bộ nhớ cho model nhận diện.',
      headline: 'Trình duyệt không đủ bộ nhớ cho model',
      detail: 'Đóng hẳn trình duyệt (trên iPhone: vuốt lên ở trình chuyển ứng dụng để tắt Safari), đóng bớt tab khác, rồi mở lại trang và bật camera.',
      loadingText: 'Model chưa tải được · thiếu bộ nhớ',
    };
  }
  if (/model|tensor|onnx|webgpu|webassembly|wasm|worker inference|inference session/.test(searchable)) {
    return {
      error: message,
      headline: 'Không tải được bộ suy luận',
      detail: 'Luồng camera đã được dừng an toàn. Tải lại trang rồi thử lại; nếu lỗi lặp lại, kiểm tra WebGPU/WASM.',
      loadingText: 'Model chưa tải được · camera đã dừng an toàn',
    };
  }
  if (source === 'imou') {
    return {
      error: message,
      headline: 'Không kết nối được Imou Cloud',
      detail: 'Kiểm tra camera đang trực tuyến và kết nối mạng, sau đó thử lại.',
      loadingText: 'Luồng Imou chưa sẵn sàng',
    };
  }
  return {
    error: message,
    headline: 'Không thể khởi động camera',
    detail: 'Kiểm tra thiết bị camera và kết nối, sau đó thử lại.',
    loadingText: 'Camera chưa khởi động',
  };
}
