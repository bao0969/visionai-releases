import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhoneHoldTrackerState, updatePhoneHoldTracker } from './phone-hold-tracker.ts';

test('không xác nhận ngay ở khung hình đầu tiên', () => {
  const state = createPhoneHoldTrackerState();
  const result = updatePhoneHoldTracker(state, 7, 0, 1500);
  assert.equal(result.confirmed, false);
});

test('xác nhận sau khi cùng một track duy trì đủ thời gian', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, 7, 0, 1500);
  state = result.state;
  result = updatePhoneHoldTracker(state, 7, 1600, 1500);
  assert.equal(result.confirmed, true);
});

test('người khác cầm điện thoại không kế thừa hoặc phá timer của người đầu tiên', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, 7, 0, 1500);
  state = result.state;
  // Track 9 (a different person) is the phone-owner for one frame.
  result = updatePhoneHoldTracker(state, 9, 500, 1500);
  state = result.state;
  assert.equal(result.confirmed, false);
  // Track 7 resumes: its own timer must still be intact from time 0, not
  // reset by track 9's appearance in between.
  result = updatePhoneHoldTracker(state, 7, 1600, 1500);
  assert.equal(result.confirmed, true);
});

test('không có ai ngồi cầm điện thoại thì không xác nhận', () => {
  const state = createPhoneHoldTrackerState();
  const result = updatePhoneHoldTracker(state, null, 0, 1500);
  assert.equal(result.confirmed, false);
  assert.equal(result.sinceMs, 0);
});

test('track biến mất quá lâu thì bị quên, phải tích lại từ đầu', () => {
  let state = createPhoneHoldTrackerState();
  let result = updatePhoneHoldTracker(state, 7, 0, 1500);
  state = result.state;
  // Track 7 gone for longer than the forget window.
  result = updatePhoneHoldTracker(state, null, 3000, 1500);
  state = result.state;
  result = updatePhoneHoldTracker(state, 7, 3100, 1500);
  assert.equal(result.confirmed, false, 'phải tích lại từ đầu, chưa đủ 1500ms kể từ 3100');
});
