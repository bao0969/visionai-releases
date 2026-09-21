import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INFERENCE_FAILURES_BEFORE_REBUILD,
  describeStartFailure,
  knifeModelLoadable,
  planInferenceRecovery,
} from './inference-health.ts';

test('một vài khung hình lỗi lẻ tẻ thì cứ chạy tiếp', () => {
  for (let n = 0; n < INFERENCE_FAILURES_BEFORE_REBUILD; n += 1) {
    assert.equal(planInferenceRecovery(n, false), 'retry');
  }
});

test('lỗi liên tiếp là engine hỏng, phải dựng lại và bỏ WebGPU', () => {
  // The production capture: every frame throwing the same WASM fault because
  // the heap was already corrupt. Retrying that session can never work.
  assert.equal(planInferenceRecovery(INFERENCE_FAILURES_BEFORE_REBUILD, false), 'rebuild-without-webgpu');
  assert.equal(planInferenceRecovery(50, false), 'rebuild-without-webgpu');
});

test('dựng lại rồi vẫn hỏng thì phải dừng, không dựng lại vô hạn', () => {
  assert.equal(planInferenceRecovery(INFERENCE_FAILURES_BEFORE_REBUILD, true), 'give-up');
  assert.equal(planInferenceRecovery(500, true), 'give-up');
});

test('đếm lại từ đầu sau một khung hình thành công', () => {
  // The caller resets the counter, so zero must always mean healthy again even
  // after a rebuild has happened.
  assert.equal(planInferenceRecovery(0, true), 'retry');
});

// --- A start that failed after the rebuild ------------------------------
// Measured on production: the rebuild dropped WebGPU as designed, then the CPU
// run's first probe threw "memory access out of bounds" before scoring a frame.
// The heap is the page's, so no session built on that page can avoid it.

test('khởi động hỏng lần đầu vẫn là lỗi camera/mạng bình thường', () => {
  const report = describeStartFailure(false);
  assert.equal(report.headline, 'Không thể khởi động');
  assert.match(report.detail, /quyền camera/);
});

test('khởi động hỏng sau khi đã dựng lại thì phải nói thật là engine chết', () => {
  const report = describeStartFailure(true);
  assert.notEqual(report.headline, 'Không thể khởi động');
  assert.match(report.detail, /tải lại trang/, 'chỉ một trang mới mới cấp lại vùng nhớ WASM');
  assert.doesNotMatch(report.detail, /quyền camera/, 'không đổ lỗi cho quyền camera');
  assert.doesNotMatch(report.detail, /kết nối mạng/, 'không đổ lỗi cho mạng');
});

// --- The knife detector and the WebGPU runtime ---------------------------
// Measured twice on production, Intel gen-12lp: loading this model on WebGPU
// corrupted the shared WASM heap 0.1s later and stopped the whole engine at
// t=40. The identical run without it scored 168/168 frames with zero errors and
// confirmed posture at 100%. The healthy detectors must not be spent on it.

test('runtime WebGPU thì không nạp model dao', () => {
  assert.equal(knifeModelLoadable(true), false);
});

test('runtime CPU/proxy thì nạp model dao bình thường', () => {
  // On the proxy runtime the same model is healthy and runs off the main
  // thread: created 38ms, ran 534ms, steady 501/572/510/639ms.
  assert.equal(knifeModelLoadable(false), true);
});
