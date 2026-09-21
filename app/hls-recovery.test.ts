import assert from 'node:assert/strict';
import test from 'node:test';

import {
  hlsFatalKind,
  IMOU_SOURCE_MEASURED_LIFETIME_MS,
  IMOU_SOURCE_REFRESH_MS,
  isStreamStalled,
  STREAM_STALL_RECOVERY_MS,
  hlsRecoveryDelay,
  MAX_HLS_RECOVERY_ATTEMPTS,
  planHlsRecovery,
  shouldRefreshImouSource,
} from './hls-recovery.ts';

test('lỗi mạng: thử lại nguồn cũ một lần rồi phải xin URL mới', () => {
  // The Imou media ticket expires after five minutes. Retrying the same URL
  // after that can never succeed, so the plan has to escalate to a new one.
  assert.deepEqual(planHlsRecovery('network', 1), { action: 'restart-load', delayMs: 1_000 });
  assert.equal(planHlsRecovery('network', 2).action, 'reload-source');
  assert.equal(planHlsRecovery('network', 3).action, 'reload-source');
});

test('lỗi media: dựng lại buffer tại chỗ hai lần rồi mới đổi nguồn', () => {
  assert.equal(planHlsRecovery('media', 1).action, 'recover-media');
  assert.equal(planHlsRecovery('media', 2).action, 'recover-media');
  assert.equal(planHlsRecovery('media', 3).action, 'reload-source');
});

test('hết lượt thì phải dừng hẳn, không thử lại vô hạn', () => {
  assert.equal(planHlsRecovery('network', MAX_HLS_RECOVERY_ATTEMPTS + 1).action, 'give-up');
  assert.equal(planHlsRecovery('media', MAX_HLS_RECOVERY_ATTEMPTS + 1).action, 'give-up');
  // A camera that cannot come back must say so rather than hammer the vendor
  // cloud in a loop that looks like monitoring.
  assert.equal(planHlsRecovery('other', 1).action, 'give-up');
});

test('độ trễ tăng dần và có trần', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map(hlsRecoveryDelay),
    [1_000, 2_000, 4_000, 8_000, 8_000, 8_000],
  );
  assert.equal(hlsRecoveryDelay(0), 1_000);
});

test('loại lỗi lạ không được đoán bừa thành có thể phục hồi', () => {
  assert.equal(hlsFatalKind('networkError'), 'network');
  assert.equal(hlsFatalKind('mediaError'), 'media');
  assert.equal(hlsFatalKind('keySystemError'), 'other');
  assert.equal(hlsFatalKind(undefined), 'other');
  assert.equal(hlsFatalKind(7), 'other');
});

test('luồng chết lặng lẽ cũng phải được coi là chết', () => {
  // Watched in production: the Imou feed stopped producing frames, the frame
  // clock reported it frozen for minutes, and hls.js raised nothing fatal. A
  // fatal error is one way a stream dies; silence is the other.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS), true);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS + 1), true);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS - 1), false);
  // Ordinary jitter must not tear down a stream that is about to recover: the
  // live-edge watchdog alone tolerates six seconds of drift.
  assert.equal(isStreamStalled(6_000), false);
  assert.equal(isStreamStalled(0), false);
  assert.equal(isStreamStalled(Number.NaN), false);
});

test('video bị trình duyệt tạm dừng không được coi là luồng chết', () => {
  // A background tab has its video-only media paused to save power, which stops
  // media time exactly like a frozen stream does. Without this the dashboard
  // would reconnect on a timer while nobody was looking, spend its whole budget
  // on a healthy stream, and then stop the camera by itself.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, true), false);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, false), true);
  // The default stays the strict reading, so a caller that forgets the flag
  // errs towards reconnecting rather than towards sitting blind.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10), true);
});

// --- Proactive playlist refresh -----------------------------------------
// The playlist the player polls dies after ~47-51s (measured twice on
// production: 50.7s and 47.5s), and hls.js then burns about eight seconds
// retrying a dead URL before the failure escalates. That retry window is the
// outage the operator sees as "runs a minute, cuts out, comes back".

test('refresh phải đến trước hạn đo được, có biên an toàn', () => {
  assert.ok(
    IMOU_SOURCE_REFRESH_MS < IMOU_SOURCE_MEASURED_LIFETIME_MS,
    'làm mới sau khi URL đã chết thì vô nghĩa',
  );
  assert.ok(
    IMOU_SOURCE_MEASURED_LIFETIME_MS - IMOU_SOURCE_REFRESH_MS >= 10_000,
    'cần ít nhất 10s biên để chịu được round trip chậm và dao động của Imou',
  );
});

test('đang chạy và rảnh thì mới làm mới', () => {
  assert.equal(
    shouldRefreshImouSource({ running: true, recoveryPending: false, refreshInFlight: false }),
    true,
  );
});

test('không làm mới chồng lên một recovery đang chạy', () => {
  // Two source swaps at once would cause the outage this exists to prevent.
  assert.equal(
    shouldRefreshImouSource({ running: true, recoveryPending: true, refreshInFlight: false }),
    false,
  );
});

test('không làm mới chồng lên chính nó', () => {
  assert.equal(
    shouldRefreshImouSource({ running: true, recoveryPending: false, refreshInFlight: true }),
    false,
  );
});

test('camera đã dừng thì không xin URL mới nữa', () => {
  assert.equal(
    shouldRefreshImouSource({ running: false, recoveryPending: false, refreshInFlight: false }),
    false,
  );
});
