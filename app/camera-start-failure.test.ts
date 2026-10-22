import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCameraStartFailure } from './camera-start-failure.ts';

test('phân biệt lỗi quyền camera với lỗi kết nối chung', () => {
  const result = describeCameraStartFailure(new DOMException('Permission denied', 'NotAllowedError'), 'webcam');
  assert.match(result.headline, /quyền/i);
  assert.match(result.error, /thanh địa chỉ/i);
});

test('lỗi model giữ nguyên lý do ngắn và không đổ cho Imou', () => {
  const result = describeCameraStartFailure(new Error('Model không chạy được trên WASM.'), 'imou');
  assert.equal(result.error, 'Model không chạy được trên WASM.');
  assert.match(result.headline, /suy luận/i);
  assert.match(result.loadingText, /Model chưa tải được/);
});

test('Safari từ chối bộ nhớ WebAssembly thì hướng dẫn tắt hẳn trình duyệt, kể cả với nguồn Imou', () => {
  for (const source of ['webcam', 'imou'] as const) {
    const result = describeCameraStartFailure(new RangeError('Out of memory'), source);
    assert.match(result.headline, /bộ nhớ/);
    assert.match(result.detail, /Safari/);
    assert.equal(result.error, 'Trình duyệt từ chối cấp bộ nhớ cho model nhận diện.');
  }
});

test('lỗi Imou có hướng xử lý riêng', () => {
  const result = describeCameraStartFailure(new Error('Camera đang ngoại tuyến.'), 'imou');
  assert.match(result.headline, /Imou Cloud/);
  assert.match(result.detail, /trực tuyến/i);
});

test('thông báo runtime bị giới hạn độ dài', () => {
  const result = describeCameraStartFailure(new Error('x'.repeat(1_000)), 'webcam');
  assert.equal(result.error.length, 320);
});
