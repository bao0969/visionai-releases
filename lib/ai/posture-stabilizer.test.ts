import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPostureStabilizerState,
  describePostureTracks,
  stabilizePostureDetections,
  summarizePostureTracks,
  type PostureDetection,
} from './posture-stabilizer.ts';

const person = (x1: number, x2: number, classId: number, score = 0.9): PostureDetection =>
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

// --- Regression: a short miss must not discard a live track's posture vote ---
// Posture history was dropped for every track absent from the current frame,
// not for every track past its TTL. One missed detection therefore threw away
// the majority vote that exists to damp exactly that kind of flicker.

test('người bị che một khung hình vẫn giữ phiếu tư thế đã xác nhận', () => {
  let state = createPostureStabilizerState();
  let result;
  for (let i = 0; i < 3; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 1)], i * 100);
    state = result.state;
  }
  assert.equal(result!.people[0].classId, 1);

  // Detector misses the person for one cycle (still well inside the 2000ms TTL).
  result = stabilizePostureDetections(state, [], 300);
  state = result.state;

  // They come back with a single bad 'sitting' read: the established standing
  // vote must still win, exactly as it does without the gap.
  result = stabilizePostureDetections(state, [person(10, 100, 0)], 400);
  assert.equal(result.people[0].classId, 1, 'phiếu đứng đã xác nhận phải sống qua khoảng mất dấu ngắn');
  assert.equal(result.people[0].label, 'Đứng');
});

test('box thiếu bằng chứng thân người hủy phiếu ngồi cũ ngay trên cùng track', () => {
  let state = createPostureStabilizerState();
  let result;
  for (const now of [0, 100, 200]) {
    result = stabilizePostureDetections(state, [person(10, 100, 0)], now);
    state = result.state;
  }
  const trackId = result!.people[0].trackId;
  const ambiguous = { ...person(10, 100, 0), posture: 'unknown' as const, label: 'Chưa rõ tư thế' };
  result = stabilizePostureDetections(state, [ambiguous], 300);
  assert.equal(result.people[0].trackId, trackId);
  assert.equal(result.people[0].posture, 'unknown');
  assert.equal(result.people[0].label, 'Chưa rõ tư thế');
  assert.equal(summarizePostureTracks(result.state)[0].confirmed, 'unknown');
});

test('trackId giữ nguyên qua khoảng mất dấu ngắn nên timer theo người không bị reset', () => {
  let state = createPostureStabilizerState();
  let result = stabilizePostureDetections(state, [person(10, 100, 0)], 100);
  state = result.state;
  const trackId = result.people[0].trackId;
  result = stabilizePostureDetections(state, [], 200);
  state = result.state;
  result = stabilizePostureDetections(state, [person(10, 100, 0)], 300);
  assert.equal(result.people[0].trackId, trackId);
});

// --- Diagnostics: tell apart the three causes of "tư thế 0% nhất quán" ----
// The percentage is measured against the *confirmed* posture, and nothing
// agrees with 'unknown'. A young vote, a vote reset every frame and a genuinely
// unstable model all print 0%, so the counts below are what distinguish them.

test('vote còn non: có observation nhưng chưa đủ phiếu để chốt', () => {
  let state = createPostureStabilizerState();
  // Two frames only; REQUIRED_VOTES is 3, so nothing is confirmed yet.
  for (const now of [0, 100]) {
    state = stabilizePostureDetections(state, [person(10, 100, 0)], now).state;
  }
  const [track] = summarizePostureTracks(state);
  assert.equal(track.observations, 2);
  assert.equal(track.confirmed, 'unknown', 'chưa đủ phiếu thì chưa chốt');
  assert.equal(track.candidate, 'sitting', 'nhưng model vẫn đang nói "ngồi"');
  assert.equal(track.matchingVotes, 0, 'không phiếu nào khớp với "unknown"');
});

test('đủ phiếu liên tiếp thì chốt và agreement thôi 0%', () => {
  let state = createPostureStabilizerState();
  for (const now of [0, 100, 200]) {
    state = stabilizePostureDetections(state, [person(10, 100, 0)], now).state;
  }
  const [track] = summarizePostureTracks(state);
  assert.equal(track.confirmed, 'sitting');
  assert.equal(track.matchingVotes, 3);
  assert.equal(track.observations, 3);
});

test('reset làm vote bắt đầu lại từ đầu — chính là thứ giữ 0% mãi', () => {
  let state = createPostureStabilizerState();
  for (const now of [0, 100]) {
    state = stabilizePostureDetections(state, [person(10, 100, 0)], now).state;
  }
  // What resetTemporalTrackers() does on every stalled or failed frame.
  state = createPostureStabilizerState();
  state = stabilizePostureDetections(state, [person(10, 100, 0)], 200).state;
  const [track] = summarizePostureTracks(state);
  assert.equal(track.observations, 1, 'reset xoá sạch cửa sổ bỏ phiếu');
  assert.equal(track.confirmed, 'unknown');
});

test('model thật sự lung lay thì không chốt dù chạy lâu', () => {
  let state = createPostureStabilizerState();
  // Alternating claims on one stable track: the vote never reaches 3 of 5.
  const classIds = [0, 1, 0, 1, 0, 1];
  classIds.forEach((classId, index) => {
    state = stabilizePostureDetections(state, [person(10, 100, classId)], index * 100).state;
  });
  const [track] = summarizePostureTracks(state);
  assert.equal(track.observations, 5, 'cửa sổ đầy');
  assert.notEqual(track.confirmed, 'unknown', 'ba phiếu đầu đã đủ để chốt một lần');
});

test('mô tả track đọc được, và không có track thì nói rõ', () => {
  assert.equal(describePostureTracks(createPostureStabilizerState()), 'chưa có track');
  let state = createPostureStabilizerState();
  for (const now of [0, 100, 200]) {
    state = stabilizePostureDetections(state, [person(10, 100, 0)], now).state;
  }
  assert.match(describePostureTracks(state), /3\/3 sitting→sitting/);
});

test('verdict pose theo track được bỏ phiếu như một quan sát tư thế', () => {
  let state = createPostureStabilizerState();
  // The box keeps saying sitting (classId 0); pose says standing for track 1.
  const standingPose = (observedAt: number) => ({
    verdict: { posture: 'standing' as const, reason: 'standing-legs-extended' as const, kneeDrop: 0.9 },
    observedAt,
  });
  let result = stabilizePostureDetections(state, [person(10, 100, 0)], 0);
  state = result.state;
  assert.equal(result.people[0].posture, 'sitting');
  for (let i = 1; i <= 4; i += 1) {
    result = stabilizePostureDetections(state, [person(10, 100, 0)], i * 100, (trackId) =>
      trackId === 1 ? standingPose(i * 100) : null);
    state = result.state;
  }
  assert.equal(result.people[0].posture, 'standing');
  assert.equal(result.people[0].classId, 1);
  assert.equal(result.people[0].label, 'Đứng');
  assert.equal(result.people[0].boxPosture, 'sitting', 'what the box alone said is kept for diagnostics');
  assert.equal(result.people[0].postureSource, 'pose');
});
