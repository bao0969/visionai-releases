import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INFERENCE_FAILURES_BEFORE_REBUILD,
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
