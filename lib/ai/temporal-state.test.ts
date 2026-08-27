import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPostureState,
  updatePostureState,
  type PostureObservation,
} from './temporal-state.ts';

function observation(posture: PostureObservation['posture'], confidence = 0.9, at = 0): PostureObservation {
  return { posture, confidence, observedAt: at };
}

test('một frame sai không làm track đang đứng đổi ngay sang ngồi', () => {
  let state = createPostureState(7);
  state = updatePostureState(state, observation('standing', 0.9, 0));
  state = updatePostureState(state, observation('standing', 0.9, 100));
  state = updatePostureState(state, observation('standing', 0.9, 200));
  assert.equal(state.confirmed, 'standing');

  state = updatePostureState(state, observation('sitting', 0.95, 300));
  assert.equal(state.confirmed, 'standing');
  assert.equal(state.transitioning, true);
});

test('ba quan sát ổn định xác nhận chuyển từ đứng sang ngồi', () => {
  let state = createPostureState(8);
  for (const [index, posture] of ['standing', 'standing', 'standing', 'sitting', 'sitting', 'sitting'].entries()) {
    state = updatePostureState(state, observation(posture as PostureObservation['posture'], 0.9, index * 100));
  }
  assert.equal(state.confirmed, 'sitting');
  assert.equal(state.transitioning, false);
});

test('keypoint không đủ giữ trạng thái unknown thay vì ép ngồi hoặc đứng', () => {
  let state = createPostureState(9);
  state = updatePostureState(state, observation('unknown', 0.2, 0));
  state = updatePostureState(state, observation('unknown', 0.3, 100));
  state = updatePostureState(state, observation('unknown', 0.1, 200));
  assert.equal(state.confirmed, 'unknown');
});

test('observation quá cũ không được thay đổi trạng thái hiện tại', () => {
  let state = createPostureState(10);
  state = updatePostureState(state, observation('standing', 0.9, 500));
  const unchanged = updatePostureState(state, observation('sitting', 0.99, 400));
  assert.deepEqual(unchanged, state);
});
