import assert from 'node:assert/strict';
import test from 'node:test';
import { createPostureStabilizerState, stabilizePostureDetections } from './posture-stabilizer.ts';

const person = (x1: number, x2: number, classId: number, score = 0.9) =>
  ({ x1, y1: 10, x2, y2: 210, score, classId, label: classId === 1 ? 'Đứng' : 'Ngồi' });

test('một khung hình sai không lật ngay trạng thái người đang đứng', () => {
  let state = createPostureStabilizerState();
  let result;
  for (let i = 0; i < 3; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 1)], i * 100);
    state = result.state;
  }
  assert.equal(result!.people[0].classId, 1);

  result = stabilizePostureDetections(state, [person(10, 100, 0)], 300);
  // Single flicker: still reports the established 'standing' vote, not the
  // raw single-frame 'sitting' misread.
  assert.equal(result.people[0].classId, 1);
  assert.equal(result.people[0].label, 'Đứng');
});

test('ba khung hình liên tiếp xác nhận chuyển trạng thái thật', () => {
  let state = createPostureStabilizerState();
  let result;
  for (let i = 0; i < 3; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 1)], i * 100);
    state = result.state;
  }
  for (let i = 3; i < 6; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 0)], i * 100);
    state = result.state;
  }
  assert.equal(result!.people[0].classId, 0);
  assert.equal(result!.people[0].label, 'Ngồi');
});

test('người mới xuất hiện dùng nhãn khung hình đầu tiên, không bị coi là unknown', () => {
  const state = createPostureStabilizerState();
  const result = stabilizePostureDetections(state, [person(10, 100, 1)], 0);
  assert.equal(result.people[0].classId, 1);
});

test('hai người không lẫn trạng thái của nhau', () => {
  let state = createPostureStabilizerState();
  let result;
  for (let i = 0; i < 3; i += 1) {
    result = stabilizePostureDetections(
      state,
      [person(10, 100, 1), person(300, 400, 0)],
      i * 100,
    );
    state = result.state;
  }
  // Person A (left box) flickers to sitting once; person B (right box) must
  // stay unaffected regardless of iteration order in the detections array.
  result = stabilizePostureDetections(state, [person(10, 100, 0), person(300, 400, 0)], 300);
  assert.equal(result.people[0].classId, 1, 'người A vẫn giữ đứng qua 1 khung sai');
  assert.equal(result.people[1].classId, 0, 'người B vẫn ngồi như cũ, không bị ảnh hưởng');
});

test('track hết hạn (rời khung hình) không giữ trạng thái cũ cho track mới cùng vị trí', () => {
  let state = createPostureStabilizerState();
  let result;
  for (let i = 0; i < 3; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 1)], i * 100);
    state = result.state;
  }
  // Person leaves for longer than the tracker TTL (2000ms).
  result = stabilizePostureDetections(state, [], 3000);
  state = result.state;
  // A new person appears in the same spot — must not inherit the old
  // 'standing' confirmed vote; single fresh frame reports raw label.
  result = stabilizePostureDetections(state, [person(10, 100, 0)], 3100);
  assert.equal(result.people[0].classId, 0);
});
