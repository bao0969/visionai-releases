import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ENGINE_FRAME_ERROR,
  GENERIC_FRAME_ERROR,
  clearRecoveredFrameError,
  isMachineErrorText,
  operatorFrameError,
  operatorMessage,
} from './inference-error.ts';

test('a recovered frame clears its failure without erasing a newer camera fault', () => {
  const frameError = operatorFrameError(new Error('memory access out of bounds'));
  assert.equal(clearRecoveredFrameError(frameError, frameError), '');
  const streamError = 'Mất kết nối luồng Imou Cloud.';
  assert.equal(clearRecoveredFrameError(streamError, frameError), streamError);
  assert.equal(clearRecoveredFrameError('', frameError), '');
});

// Captured from the production dashboard while a real Imou stream was running.
const REAL_ORT_ERROR = 'failed to call OrtRun(). ERROR_CODE: 1, ERROR_MESSAGE: '
  + '/mnt/azure_nvme_temp/_work/1/s/onnxruntime/core/providers/webgpu/buffer_manager.cc:553 '
  + 'auto onnxruntime::webgpu::BufferManager::Download(WGPUBuffer, void *, size_t)::(lambda)::'
  + 'operator()(wgpu::MapAsyncStatus, wgpu::StringView) const status == wgpu::MapAsyncStatus::Success '
  + 'was false. Failed to download data from buffer: Buffer was unmapped before mapping was resolved.';

test('lỗi nội bộ của ONNX Runtime không được hiện nguyên văn cho người trực', () => {
  const shown = operatorFrameError(new Error(REAL_ORT_ERROR));
  assert.equal(shown, ENGINE_FRAME_ERROR);
  // The build-server path is the part that must never reach a browser.
  assert.doesNotMatch(shown, /azure_nvme_temp|buffer_manager|onnxruntime|ERROR_CODE/);
});

test('lỗi WASM ngắn gọn cũng không được lọt ra banner', () => {
  // Captured from the production banner after the first fix shipped: short
  // enough to pass a length check, with no path, no stack and no error code —
  // and meaningless to the person watching the cameras.
  assert.equal(operatorFrameError(new Error('memory access out of bounds')), ENGINE_FRAME_ERROR);
  assert.equal(operatorFrameError(new Error('Aborted(). Build with -sASSERTIONS')), ENGINE_FRAME_ERROR);
  assert.equal(
    operatorFrameError(new Error('null function or function signature mismatch')),
    ENGINE_FRAME_ERROR,
  );
});

test('câu thông báo của chính ứng dụng thì giữ nguyên', () => {
  for (const message of [
    'Không khởi tạo được vùng camera.',
    'Chưa chọn camera RTSP. Hãy thêm một camera trước.',
    'Trình duyệt không hỗ trợ phát luồng Imou.',
  ]) {
    assert.equal(operatorFrameError(new Error(message)), message);
  }
});

test('nhận ra văn bản viết cho lập trình viên', () => {
  assert.ok(isMachineErrorText('RuntimeError: memory access out of bounds'));
  assert.ok(isMachineErrorText('at runSession (app/vision.ts:120)'));
  // Built from a char code so the backslashes survive every editor and
  // transport between here and disk.
  const sep = String.fromCharCode(92);
  assert.ok(isMachineErrorText(`C:${sep}Users${sep}x${sep}model.onnx không đọc được`));
  assert.ok(isMachineErrorText('x'.repeat(200)));
  assert.ok(isMachineErrorText('dòng một\ndòng hai'));
  assert.ok(!isMachineErrorText('Không tải được danh sách model.'));
});

test('thứ ném ra không phải Error vẫn cho ra câu đọc được', () => {
  assert.equal(operatorFrameError('chuỗi trần'), GENERIC_FRAME_ERROR);
  assert.equal(operatorFrameError(undefined), GENERIC_FRAME_ERROR);
  assert.equal(operatorFrameError(new Error('   ')), GENERIC_FRAME_ERROR);
});

test('operatorMessage giữ câu của ứng dụng, thay câu của thư viện', () => {
  const fallback = 'Không thêm được camera.';
  assert.equal(operatorMessage(new Error('Tên camera không được để trống.'), fallback), 'Tên camera không được để trống.');
  // What these call sites were actually leaking: browser and platform text.
  assert.equal(operatorMessage(new Error('Failed to fetch'), fallback), fallback);
  assert.equal(operatorMessage(new Error('QuotaExceededError: Storage is full'), fallback), fallback);
  assert.equal(operatorMessage(new Error('NotAllowedError'), fallback), fallback);
  assert.equal(operatorMessage('không phải Error', fallback), fallback);
  assert.equal(operatorMessage(null, fallback), fallback);
});
