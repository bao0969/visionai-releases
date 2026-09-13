import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPhoneHoldTrackerState,
  updatePhoneHoldTracker,
  type PhoneHoldObservation,
} from './phone-hold-tracker.ts';

const HOLD = { confirmMs: 1500 } as const;
const frame = (...observations: Array<readonly [number, PhoneHoldObservation]>) => observations;

test('không xác nhận ngay ở khung hình đầu tiên', () => {
  const state = createPhoneHoldTrackerState();
  const result = updatePhoneHoldTracker(state, frame([7, 'positive']), 0, HOLD);
  assert.deepEqual(result.confirmed, []);
});

test('xác nhận sau khi cùng một track duy trì đủ thời gian', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 0, HOLD);
  state = result.state;
  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 1600, HOLD);
  assert.deepEqual(result.confirmed, [7]);
  assert.equal(result.entries.get(7)?.heldMs, 1600);
});

test('hai người đủ điều kiện tạo hai xác nhận độc lập, không kế thừa timer của nhau', () => {
  let state = createPhoneHoldTrackerState();
  // Person 7 starts holding 800ms before person 9 does.
  let result = updatePhoneHoldTracker(state, frame([7, 'positive'], [9, 'negative']), 0, HOLD);
  state = result.state;
  result = updatePhoneHoldTracker(state, frame([7, 'positive'], [9, 'positive']), 800, HOLD);
  state = result.state;
  assert.deepEqual(result.confirmed, []);

  // 7 has now held for 1600ms, 9 for only 800ms: exactly one confirmation.
  result = updatePhoneHoldTracker(state, frame([7, 'positive'], [9, 'positive']), 1600, HOLD);
  state = result.state;
  assert.deepEqual(result.confirmed, [7], 'người 9 chưa đủ thời gian, không được ăn theo người 7');
  assert.equal(result.entries.get(9)?.heldMs, 800);

  // And 9 confirms on its own schedule, without 7 blocking it.
  result = updatePhoneHoldTracker(state, frame([7, 'positive'], [9, 'positive']), 2400, HOLD);
  assert.deepEqual(result.confirmed, [7, 9]);
});

test('không có ai ngồi cầm điện thoại thì không xác nhận', () => {
  const state = createPhoneHoldTrackerState();
  const result = updatePhoneHoldTracker(state, frame(), 0, HOLD);
  assert.deepEqual(result.confirmed, []);
  assert.equal(result.entries.size, 0);
});

test('track biến mất quá lâu thì bị quên, phải tích lại từ đầu', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 0, HOLD);
  state = result.state;
  // Track 7 gone (not reported at all) for longer than the forget window.
  result = updatePhoneHoldTracker(state, frame(), 3000, HOLD);
  state = result.state;
  assert.equal(result.entries.size, 0);
  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 3100, HOLD);
  assert.deepEqual(result.confirmed, [], 'phải tích lại từ đầu, chưa đủ 1500ms kể từ 3100');
});

// --- Regression: a confirmed negative must break the continuity chain ---
// The "continuously for confirmMs" claim was computed from `since` alone, and
// `since` survived every frame on which the person was observed NOT holding a
// phone. One positive frame followed by 1.5s of negatives then one more
// positive therefore reported a confirmed 1.6s hold that never happened.

test('khung hình âm tính có mặt người làm đứt chuỗi xác nhận', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 100, HOLD);
  state = result.state;
  assert.deepEqual(result.confirmed, []);

  // Person 7 is still visible and clearly NOT holding a phone.
  result = updatePhoneHoldTracker(state, frame([7, 'negative']), 200, HOLD);
  state = result.state;
  result = updatePhoneHoldTracker(state, frame([7, 'negative']), 1000, HOLD);
  state = result.state;

  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 1700, HOLD);
  assert.deepEqual(
    result.confirmed,
    [],
    'chỉ có 1 khung dương ở 100ms và 1 khung dương ở 1700ms: không phải giữ liên tục 1500ms',
  );
  assert.equal(result.entries.get(7)?.heldMs, 0);
});

test('khoảng unknown ngắn giữ chuỗi nhưng không được tính là thời gian đang cầm', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 100, HOLD);
  state = result.state;
  // One occluded frame: evidence is absent, not contradictory.
  result = updatePhoneHoldTracker(state, frame([7, 'unknown']), 300, HOLD);
  state = result.state;
  assert.equal(result.entries.get(7)?.bridgingUnknown, true, 'chuỗi vẫn mở');
  assert.equal(result.entries.get(7)?.heldMs, 0);

  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 400, HOLD);
  state = result.state;
  assert.equal(result.entries.get(7)?.heldMs, 0, '300ms không quan sát được không phải thời gian cầm');

  // Wall-clock is now 1900ms since the first positive frame, but only 1400ms of
  // it was actually observed as a hold: still short of the 1500ms threshold.
  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 1800, HOLD);
  assert.equal(result.entries.get(7)?.heldMs, 1400);
  assert.deepEqual(result.confirmed, []);

  result = updatePhoneHoldTracker(result.state, frame([7, 'positive']), 1900, HOLD);
  assert.deepEqual(result.confirmed, [7]);
});

test('unknown kéo dài quá grace thì đứt chuỗi', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 0, HOLD);
  state = result.state;
  result = updatePhoneHoldTracker(state, frame([7, 'unknown']), 100, HOLD);
  state = result.state;
  result = updatePhoneHoldTracker(state, frame([7, 'unknown']), 900, { ...HOLD, unknownGraceMs: 400 });
  state = result.state;
  assert.equal(result.entries.size, 0, 'mất dấu bằng chứng quá lâu phải coi như chưa từng xác nhận');
  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 1000, HOLD);
  assert.deepEqual(result.confirmed, []);
});

test('track không được báo cáo coi như unknown, không phải âm tính', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, frame([7, 'positive']), 0, { confirmMs: 1500, unknownGraceMs: 1000 });
  state = result.state;
  result = updatePhoneHoldTracker(state, frame(), 200, { confirmMs: 1500, unknownGraceMs: 1000 });
  state = result.state;
  assert.equal(result.entries.get(7)?.bridgingUnknown, true);
  result = updatePhoneHoldTracker(state, frame([7, 'positive']), 300, { confirmMs: 1500, unknownGraceMs: 1000 });
  assert.equal(result.entries.get(7)?.heldMs, 0);
  assert.equal(result.entries.size, 1, 'chuỗi vẫn còn sống sau một khung hình thiếu dữ liệu');
});
