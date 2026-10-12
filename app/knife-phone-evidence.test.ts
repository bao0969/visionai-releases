import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPhoneFrameEvidenceState,
  phonesForKnifeScan,
  recordPhoneFrame,
} from './knife-phone-evidence.ts';
import type { Detection, ModelKey } from './vision-base.ts';
import { KNIFE_RESULT_MAX_AGE_MS } from './knife-worker-policy.ts';

function detection(
  box: [number, number, number, number],
  score = 0.9,
  label = 'cell phone',
): Detection {
  const [x1, y1, x2, y2] = box;
  const group: ModelKey = 'phone';
  return { x1, y1, x2, y2, classId: 67, group, score, label };
}

test('điện thoại cùng khung với lần quét dao được dùng để lọc', () => {
  const phone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [phone] });
  const matched = phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 1 });
  assert.deepEqual(matched, [phone]);
});

test('điện thoại ở khung sau không được dùng để lọc khung dao cũ hơn', () => {
  const laterPhone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  // The knife worker is still scoring an older frame (1,000) when a phone
  // moves into view on a newer tick (1,200). That phone must not suppress a
  // knife seen on the older frame.
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [] });
  state = recordPhoneFrame(state, { captureTimeMs: 1_200, generation: 1, phones: [laterPhone] });
  const matched = phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 1 });
  assert.deepEqual(matched, []);
});

test('điện thoại ở khung trước (đã hết hạn hoặc không khớp) không được dùng để lọc khung dao mới hơn', () => {
  const earlierPhone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [earlierPhone] });
  // No batch was ever recorded at 1,050: the knife scan's own frame simply
  // has no matching phone evidence, so none is used — not the nearest one.
  const matched = phonesForKnifeScan(state, { captureTimeMs: 1_050, generation: 1 });
  assert.deepEqual(matched, []);
});

test('đổi phiên camera (generation khác) không dùng điện thoại của phiên trước', () => {
  const oldPhone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [oldPhone] });
  // Same capture time by coincidence, new camera run.
  const matched = phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 2 });
  assert.deepEqual(matched, []);
});

test('bằng chứng quá hạn (ngoài cửa sổ 1.5s) bị loại khỏi state', () => {
  const phone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [phone] });
  state = recordPhoneFrame(state, { captureTimeMs: 3_000, generation: 1, phones: [] });
  assert.equal(state.batches.some((item) => item.captureTimeMs === 1_000), false);
});

test('đồng hồ chạy lùi không giữ lại bằng chứng cũ', () => {
  const phone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 5_000, generation: 1, phones: [phone] });
  // A clock that moved backwards (new HLS source, re-synced media time).
  state = recordPhoneFrame(state, { captureTimeMs: 4_000, generation: 1, phones: [] });
  const matched = phonesForKnifeScan(state, { captureTimeMs: 5_000, generation: 1 });
  assert.deepEqual(matched, []);
});

test('reset (state mới) không dùng bằng chứng của phiên trước', () => {
  const phone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [phone] });
  state = createPhoneFrameEvidenceState();
  const matched = phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 1 });
  assert.deepEqual(matched, []);
});

test('giữ phone cùng khung tới giới hạn tuổi của worker, rồi loại khi quá hạn', () => {
  const phone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 1_000, generation: 1, phones: [phone] });
  state = recordPhoneFrame(state, {
    captureTimeMs: 1_000 + KNIFE_RESULT_MAX_AGE_MS, generation: 1, phones: [],
  });
  assert.deepEqual(phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 1 }), [phone]);
  state = recordPhoneFrame(state, {
    captureTimeMs: 1_001 + KNIFE_RESULT_MAX_AGE_MS, generation: 1, phones: [],
  });
  assert.deepEqual(phonesForKnifeScan(state, { captureTimeMs: 1_000, generation: 1 }), []);
});

test('đồng hồ lùi xóa cả batch cũ thấp hơn thời điểm mới, không chỉ batch ở tương lai', () => {
  const oldPhone = detection([10, 10, 50, 50]);
  let state = createPhoneFrameEvidenceState();
  state = recordPhoneFrame(state, { captureTimeMs: 3_000, generation: 1, phones: [oldPhone] });
  state = recordPhoneFrame(state, { captureTimeMs: 4_000, generation: 1, phones: [] });
  state = recordPhoneFrame(state, { captureTimeMs: 3_500, generation: 1, phones: [] });
  assert.deepEqual(phonesForKnifeScan(state, { captureTimeMs: 3_000, generation: 1 }), []);
  assert.equal(state.batches.length, 1);
});
