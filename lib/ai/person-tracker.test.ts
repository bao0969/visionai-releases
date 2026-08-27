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
