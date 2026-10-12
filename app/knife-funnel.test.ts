import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createKnifeFunnel,
  describeKnifeFunnel,
  describeLastKnifeScan,
  knifeScanStage,
  recordKnifeScan,
} from './knife-funnel.ts';

const scan = (frameId: number, counts: Partial<{
  candidates: number; rawCandidates: number; confirmed: number; held: number; maxScore: number;
}> = {}) => ({
  frameId,
  regions: 2,
  maxScore: counts.maxScore ?? 0.05,
  candidates: counts.candidates ?? 0,
  rawCandidates: counts.rawCandidates,
  confirmed: counts.confirmed ?? 0,
  held: counts.held ?? 0,
});

test('mỗi lần quét chỉ đếm một lần dù vòng lặp đọc lại nhiều lần', () => {
  let state = createKnifeFunnel();
  for (let read = 0; read < 9; read += 1) state = recordKnifeScan(state, scan(7, { candidates: 1 }));
  assert.equal(state.scans, 1);
  assert.equal(state.candidates, 1);
});

test('đếm riêng từng cửa: model, xác nhận qua lần quét, gắn với người', () => {
  let state = createKnifeFunnel();
  state = recordKnifeScan(state, scan(1, { maxScore: 0.12 }));
  state = recordKnifeScan(state, scan(2, { candidates: 1, maxScore: 0.31 }));
  state = recordKnifeScan(state, scan(3, { candidates: 1, confirmed: 1, maxScore: 0.28 }));
  state = recordKnifeScan(state, scan(4, { candidates: 1, confirmed: 1, held: 1, maxScore: 0.25 }));
  assert.deepEqual(
    [state.scans, state.candidates, state.confirmed, state.held, state.bestScore],
    [4, 3, 2, 1, 0.31],
  );
  assert.equal(
    describeKnifeFunnel(state),
    'quét 4 → có ứng viên 3 → qua 2/3 lần quét 2 → gắn người 1 · điểm cao nhất 0.31',
  );
});

test('lần quét cuối nói rõ dao dừng ở cửa nào, kể cả điểm dưới ngưỡng', () => {
  assert.equal(describeLastKnifeScan(createKnifeFunnel()), null);
  const state = recordKnifeScan(createKnifeFunnel(), scan(1, { maxScore: 0.14 }));
  assert.equal(describeLastKnifeScan(state), 'lần quét cuối: không thấy (điểm 0.14, 2 vùng)');
  assert.equal(knifeScanStage({ candidates: 1, confirmed: 0, held: 0 }), 'unconfirmed');
  assert.equal(knifeScanStage({ candidates: 1, confirmed: 1, held: 0 }), 'not-held');
  assert.equal(knifeScanStage({ candidates: 1, confirmed: 1, held: 1 }), 'held');
});

test('chưa có lần quét nào thì không báo con số', () => {
  assert.equal(describeKnifeFunnel(createKnifeFunnel()), 'chưa quét');
});

test('model có ứng viên nhưng bị loại vì trùng điện thoại khác với không thấy gì', () => {
  assert.equal(
    knifeScanStage({ candidates: 0, confirmed: 0, held: 0, rawCandidates: 1 }),
    'phone-suppressed',
  );
  assert.equal(
    knifeScanStage({ candidates: 0, confirmed: 0, held: 0, rawCandidates: 0 }),
    'none',
  );
  // A caller with no phone-suppression distinction (rawCandidates omitted)
  // keeps the old behaviour: no candidates reads as 'none'.
  assert.equal(knifeScanStage({ candidates: 0, confirmed: 0, held: 0 }), 'none');
  // A candidate that survives phone suppression still goes through the
  // existing unconfirmed/not-held/held stages, unaffected by rawCandidates.
  assert.equal(
    knifeScanStage({ candidates: 1, confirmed: 0, held: 0, rawCandidates: 1 }),
    'unconfirmed',
  );
});

test('funnel đếm riêng số lần quét bị loại do điện thoại, và nêu rõ trong mô tả', () => {
  let state = createKnifeFunnel();
  state = recordKnifeScan(state, scan(1, { candidates: 0, rawCandidates: 1, maxScore: 0.31 }));
  assert.equal(state.suppressedByPhone, 1);
  assert.equal(state.candidates, 0);
  assert.equal(state.last?.stage, 'phone-suppressed');
  assert.equal(
    describeLastKnifeScan(state),
    'lần quét cuối: có điểm nhưng bị loại vì trùng điện thoại (điểm 0.31, 2 vùng)',
  );
  assert.equal(
    describeKnifeFunnel(state),
    'quét 1 → có ứng viên 0 (loại vì trùng điện thoại 1) → qua 2/3 lần quét 0 → gắn người 0 · điểm cao nhất 0.31',
  );
});

test('một frameId bị loại do điện thoại chỉ đếm một lần dù đọc lại nhiều lần', () => {
  let state = createKnifeFunnel();
  for (let read = 0; read < 5; read += 1) {
    state = recordKnifeScan(state, scan(9, { candidates: 0, rawCandidates: 2 }));
  }
  assert.equal(state.scans, 1);
  assert.equal(state.suppressedByPhone, 1);
});
