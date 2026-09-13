import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonTracker, updatePersonTracker } from './person-tracker.ts';

const box = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, score: 0.9 });

test('giữ trackId khi một người dịch chuyển nhẹ giữa hai frame', () => {
  let state = createPersonTracker();
  state = updatePersonTracker(state, [box(10, 10, 100, 200)], 0);
  const id = state.tracks[0].trackId;
  state = updatePersonTracker(state, [box(15, 12, 105, 202)], 100);
  assert.equal(state.tracks[0].trackId, id);
});

test('người ở vị trí khác nhận trackId mới', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 0);
  state = updatePersonTracker(state, [box(300, 10, 390, 200)], 100);
  assert.notEqual(state.tracks[0].trackId, 1);
});

test('track cũ hết hạn và không được hồi sinh sau TTL', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 0);
  state = updatePersonTracker(state, [], 2500);
  assert.equal(state.tracks.length, 0);
  state = updatePersonTracker(state, [box(10, 10, 100, 200)], 2600);
  assert.equal(state.tracks[0].trackId, 2);
});

// --- Regression: occlusion shorter than the TTL must not renumber a person ---
// The TTL exists precisely so a one-frame miss does not create a new identity.
// Dropping every unmatched track made the TTL unreachable, which renumbered a
// person after any single missed detection and reset every per-track timer
// (posture vote, phone-hold confirmation) keyed on that id.

test('mất dấu một khung hình trong TTL vẫn giữ nguyên trackId', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 100);
  const id = state.tracks[0].trackId;
  state = updatePersonTracker(state, [], 200);
  state = updatePersonTracker(state, [box(10, 10, 100, 200)], 300);
  assert.equal(state.tracks[0].trackId, id, 'che khuất 1 khung hình không được sinh ID mới');
});

test('người mất dấu không được đếm như người đang nhìn thấy', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 100);
  state = updatePersonTracker(state, [], 200);
  assert.equal(state.tracks.length, 0, 'tracks = số người quan sát được ở khung hình này');
  assert.equal(state.lost.length, 1, 'track mất dấu nằm trong lost cho tới khi hết TTL');
  assert.equal(state.lost[0].trackId, 1);
});

test('track mất dấu quá TTL thì bị loại khỏi cả lost', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 0);
  state = updatePersonTracker(state, [], 1000);
  assert.equal(state.lost.length, 1);
  state = updatePersonTracker(state, [], 2100);
  assert.equal(state.lost.length, 0, 'quá 2000ms phải hết hạn hẳn');
  state = updatePersonTracker(state, [box(10, 10, 100, 200)], 2200);
  assert.notEqual(state.tracks[0].trackId, 1, 'sau TTL phải là người mới');
});

test('ghép một-một không phụ thuộc thứ tự detection', () => {
  const a = box(10, 10, 100, 200);
  const b = box(300, 10, 390, 200);
  let forward = updatePersonTracker(createPersonTracker(), [a, b], 0);
  let reversed = updatePersonTracker(createPersonTracker(), [b, a], 0);
  const forwardIdOfA = forward.tracks[0].trackId;
  const reversedIdOfA = reversed.tracks[1].trackId;

  forward = updatePersonTracker(forward, [box(12, 10, 102, 200), box(302, 10, 392, 200)], 100);
  reversed = updatePersonTracker(reversed, [box(302, 10, 392, 200), box(12, 10, 102, 200)], 100);
  assert.equal(forward.tracks[0].trackId, forwardIdOfA);
  assert.equal(reversed.tracks[1].trackId, reversedIdOfA);
});

test('hai người đi cắt nhau vẫn giữ đúng hai ID khác nhau', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 110, 210), box(200, 10, 300, 210)], 0);
  const [left, right] = state.tracks.map((track) => track.trackId);
  assert.notEqual(left, right);
  // Both step toward each other; the best-overlap pairing must not hand both
  // detections to the same track.
  state = updatePersonTracker(state, [box(40, 10, 140, 210), box(170, 10, 270, 210)], 100);
  assert.deepEqual(state.tracks.map((track) => track.trackId), [left, right]);
});

test('detection có score thấp hơn không được đổi chủ track', () => {
  const strong = { x1: 10, y1: 10, x2: 110, y2: 210, score: 0.95 };
  const weak = { x1: 200, y1: 10, x2: 300, y2: 210, score: 0.3 };
  let state = updatePersonTracker(createPersonTracker(), [strong, weak], 0);
  const ids = state.tracks.map((track) => track.trackId);
  // Same boxes, scores swapped: identity follows geometry, not score order.
  state = updatePersonTracker(state, [{ ...strong, score: 0.3 }, { ...weak, score: 0.95 }], 100);
  assert.deepEqual(state.tracks.map((track) => track.trackId), ids);
});

test('mốc thời gian lùi nhẹ không làm mất track', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 1000);
  const id = state.tracks[0].trackId;
  state = updatePersonTracker(state, [box(11, 10, 101, 200)], 980);
  assert.equal(state.tracks[0].trackId, id);
});

test('mốc thời gian lùi mạnh (đổi đồng hồ) bắt đầu lại bằng ID mới', () => {
  let state = updatePersonTracker(createPersonTracker(), [box(10, 10, 100, 200)], 10_000);
  state = updatePersonTracker(state, [box(10, 10, 100, 200)], 5);
  assert.notEqual(state.tracks[0].trackId, 1, 'không được mang danh tính cũ qua mốc thời gian mới');
  assert.equal(state.lost.length, 0);
});
