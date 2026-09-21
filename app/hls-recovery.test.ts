import assert from 'node:assert/strict';
import test from 'node:test';

import {
  hlsFatalKind,
  hlsRecoveryDelay,
  MAX_HLS_RECOVERY_ATTEMPTS,
  planHlsRecovery,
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
