import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isOverlayStale,
  OVERLAY_MAX_AGE_MS,
  OVERLAY_WATCHDOG_INTERVAL_MS,
} from './overlay-lifetime.ts';

test('overlay vẽ xong trong vòng vài chu kỳ thì không bị coi là cũ', () => {
  const now = 10_000;
  // A GPU cycle reschedules at 90ms and the slowest paused path at 250ms.
  assert.equal(isOverlayStale(now - 90, now), false);
  assert.equal(isOverlayStale(now - 250, now), false);
  assert.equal(isOverlayStale(now - OVERLAY_MAX_AGE_MS, now), false);
});

test('overlay quá hạn thì phải bị coi là cũ', () => {
  const now = 10_000;
  assert.equal(isOverlayStale(now - OVERLAY_MAX_AGE_MS - 1, now), true);
  // The case this exists for: a cycle that never finished, so nothing redrew.
  assert.equal(isOverlayStale(now - 60_000, now), true);
});

test('canvas trống thì không có gì để xóa', () => {
  assert.equal(isOverlayStale(0, 10_000), false);
});

test('đồng hồ không hợp lệ thì không được xóa bừa', () => {
  assert.equal(isOverlayStale(Number.NaN, 10_000), false);
  assert.equal(isOverlayStale(10_000, Number.NaN), false);
});

test('nhịp kiểm tra phải dày hơn hạn sử dụng của overlay', () => {
  // Otherwise stale boxes could outlive their own expiry by a whole tick.
  assert.ok(OVERLAY_WATCHDOG_INTERVAL_MS < OVERLAY_MAX_AGE_MS);
});
