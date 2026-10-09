import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeKnifeState,
  judgeKnifeResult,
  KNIFE_MAX_RESTARTS,
  KNIFE_MIN_INTERVAL_MS,
  KNIFE_RESTART_COOLDOWN_MS,
  KNIFE_RESULT_MAX_AGE_MS,
  KNIFE_THREADS,
  knifeWorkerThreads,
  planKnifeFrame,
  planKnifeRestart,
} from './knife-worker-policy.ts';

// --- Backpressure --------------------------------------------------------
// The detector takes 500-600ms on WASM. Anything that lets a second run start
// before the first returns builds a queue, and a queue answers about frames the
// camera has already passed.

test('chỉ gửi khi worker rảnh và đã hết khoảng cách tối thiểu', () => {
  assert.equal(planKnifeFrame({
    status: 'ready', inFlight: false, nowMs: 10_000, lastSentAtMs: 9_000,
  }), 'send');
});

test('worker đang chạy thì bỏ khung hình, không xếp hàng', () => {
  assert.equal(planKnifeFrame({
    status: 'ready', inFlight: true, nowMs: 10_000, lastSentAtMs: 9_000,
  }), 'busy');
});

test('chưa đủ khoảng cách thì chưa gửi', () => {
  assert.equal(planKnifeFrame({
    status: 'ready', inFlight: false, nowMs: 9_100, lastSentAtMs: 9_000,
  }), 'too-soon');
  // Exactly at the interval is allowed; a fraction under is not.
  assert.equal(planKnifeFrame({
    status: 'ready', inFlight: false, nowMs: 9_000 + KNIFE_MIN_INTERVAL_MS, lastSentAtMs: 9_000,
  }), 'send');
});

test('khung hình đầu tiên được gửi ngay, không phải chờ một chu kỳ', () => {
  assert.equal(planKnifeFrame({
    status: 'ready', inFlight: false, nowMs: 5, lastSentAtMs: 0,
  }), 'send');
});

test('worker chưa sẵn sàng hoặc đã hỏng thì không gửi gì', () => {
  for (const status of ['unavailable', 'loading', 'failed'] as const) {
    assert.equal(planKnifeFrame({
      status, inFlight: false, nowMs: 10_000, lastSentAtMs: 0,
    }), 'not-ready', status);
  }
});

// --- Identity and staleness ---------------------------------------------

test('kết quả của lần chạy camera trước bị bỏ', () => {
  assert.equal(judgeKnifeResult({
    resultGeneration: 3, currentGeneration: 4,
    resultCaptureTimeMs: 1_000, nowMs: 1_050,
  }), 'stale-generation');
});

test('kết quả quá cũ không được gắn vào khung hình hiện tại', () => {
  assert.equal(judgeKnifeResult({
    resultGeneration: 4, currentGeneration: 4,
    resultCaptureTimeMs: 1_000, nowMs: 1_000 + KNIFE_RESULT_MAX_AGE_MS + 1,
  }), 'stale-frame');
  assert.equal(judgeKnifeResult({
    resultGeneration: 4, currentGeneration: 4,
    resultCaptureTimeMs: 1_000, nowMs: 1_000 + KNIFE_RESULT_MAX_AGE_MS,
  }), 'accept');
});

test('kết quả tới từ tương lai là đồng hồ nhảy, không phải kết quả mới', () => {
  assert.equal(judgeKnifeResult({
    resultGeneration: 4, currentGeneration: 4,
    resultCaptureTimeMs: 2_000, nowMs: 1_000,
  }), 'stale-frame');
});

test('kết quả đúng lượt và còn tươi thì nhận', () => {
  assert.equal(judgeKnifeResult({
    resultGeneration: 7, currentGeneration: 7,
    resultCaptureTimeMs: 1_000, nowMs: 1_400,
  }), 'accept');
});

// --- Restart budget ------------------------------------------------------

test('lỗi lần đầu thì được khởi động lại', () => {
  assert.equal(planKnifeRestart({ restarts: 0, nowMs: 100_000, lastFailureAtMs: 0 }), 'restart');
});

test('không khởi động lại dồn dập: phải hết cooldown', () => {
  assert.equal(planKnifeRestart({
    restarts: 1, nowMs: 100_000, lastFailureAtMs: 100_000 - (KNIFE_RESTART_COOLDOWN_MS - 1),
  }), 'cooldown');
  assert.equal(planKnifeRestart({
    restarts: 1, nowMs: 100_000, lastFailureAtMs: 100_000 - KNIFE_RESTART_COOLDOWN_MS,
  }), 'restart');
});

test('hết ngân sách khởi động lại thì dừng hẳn, không lặp vô hạn', () => {
  assert.equal(planKnifeRestart({
    restarts: KNIFE_MAX_RESTARTS, nowMs: 10_000_000, lastFailureAtMs: 0,
  }), 'give-up');
  assert.equal(planKnifeRestart({
    restarts: KNIFE_MAX_RESTARTS + 5, nowMs: 10_000_000, lastFailureAtMs: 0,
  }), 'give-up');
});

// --- Fail-closed reporting ----------------------------------------------
// "Không phát hiện" is a measurement. Only a detector that ran and found
// nothing has made one.

test('worker không khả dụng hoặc lỗi thì không bao giờ nói "Không phát hiện"', () => {
  for (const status of ['unavailable', 'failed', 'loading'] as const) {
    const text = describeKnifeState({
      status, hasFreshResult: false, detectionDetail: 'Không phát hiện',
    });
    assert.doesNotMatch(text, /^Không phát hiện/, status);
  }
});

test('chưa có kết quả cho khung hình này cũng không được báo "Không phát hiện"', () => {
  const text = describeKnifeState({
    status: 'ready', hasFreshResult: false, detectionDetail: 'Không phát hiện',
  });
  assert.doesNotMatch(text, /^Không phát hiện/);
  assert.match(text, /Chưa quét/);
});

test('chạy thật và không thấy gì thì mới được báo "Không phát hiện"', () => {
  assert.equal(describeKnifeState({
    status: 'ready', hasFreshResult: true, detectionDetail: 'Không phát hiện',
  }), 'Không phát hiện');
});

test('chạy thật và thấy dao thì báo đúng kết luận của engine', () => {
  assert.equal(describeKnifeState({
    status: 'ready', hasFreshResult: true, detectionDetail: 'Có dao trong khung hình',
  }), 'Có dao trong khung hình');
});

// --- Threads -------------------------------------------------------------
// Measured on the dashboard with WebGPU doing the main model: one thread
// 570-640 ms per region, two 176 ms at lower total CPU, four 115 ms but about
// two cores and a slower main loop.

test('the knife model gets two threads only on an isolated page with cores to spare', () => {
  assert.equal(KNIFE_THREADS, 2);
  assert.equal(knifeWorkerThreads(true, 12), 2);
  assert.equal(knifeWorkerThreads(true, 8), 2);
  assert.equal(knifeWorkerThreads(true, 4), 1, 'a small machine keeps one thread');
  assert.equal(knifeWorkerThreads(true, undefined), 1);
  assert.equal(knifeWorkerThreads(false, 16), 1, 'threads need SharedArrayBuffer');
});
