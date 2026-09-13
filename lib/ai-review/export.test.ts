import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createReviewRecord,
  exportTrainingSamples,
  partitionReviewSamples,
  validateReviewSample,
} from './export.ts';
import type { ReviewSample } from './types.ts';

function sample(overrides: Partial<ReviewSample> = {}): ReviewSample {
  return {
    eventId: 'event-1', cameraId: 'camera-1', observedAt: '2026-08-27T08:00:00.000Z',
    model: { name: 'weapon-detector', version: '1.2.0' },
    prediction: { label: 'knife', confidence: 0.76, threshold: 0.75 },
    ...overrides,
  };
}

test('creates the same ID and normalized metadata for the same review', () => {
  const input = sample({ feedback: { verdict: 'wrong', reasons: ['false_alarm', 'wrong_label'], note: '  Chai nước  ', correctedLabel: 'bottle' } });
  const first = createReviewRecord(input, { reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z' });
  const second = createReviewRecord({
    ...input,
    feedback: { ...input.feedback!, reasons: ['wrong_label', 'false_alarm', 'false_alarm'] },
  }, { reviewerId: ' operator-1 ', reviewedAt: '2026-08-27T09:00:00.000Z' });
  assert.equal(first.id, second.id);
  assert.match(first.id, /^review_[0-9a-f]{16}$/);
  assert.equal(first.feedback.note, 'Chai nước');
  assert.deepEqual(first.feedback.reasons, ['false_alarm', 'wrong_label']);
});

test('rejects invalid IDs, timestamps, scores, model metadata, and empty feedback reasons', () => {
  const errors = validateReviewSample(sample({
    eventId: ' ', cameraId: '', observedAt: 'yesterday', model: { name: '', version: '' },
    prediction: { label: '', confidence: 1.2, threshold: -0.1 },
    feedback: { verdict: 'wrong', reasons: [] },
  }));
  assert.deepEqual(errors.map((error) => error.path), [
    'eventId', 'cameraId', 'observedAt', 'model.name', 'model.version',
    'prediction.label', 'prediction.confidence', 'prediction.threshold', 'feedback.reasons',
  ]);
});

test('never exports unreviewed or unsure samples into training data', () => {
  const reviewed = sample({ feedback: { verdict: 'correct', reasons: ['poor_evidence'] } });
  const unsure = sample({ eventId: 'event-2', feedback: { verdict: 'unsure', reasons: ['poor_evidence'] } });
  const exported = exportTrainingSamples([sample(), unsure, reviewed], {
    reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z',
  });
  assert.equal(exported.length, 1);
  assert.equal(exported[0].eventId, 'event-1');
  assert.equal(exported[0].trainingLabel, 'knife');
});

test('validates every production feedback reason required by the review UI at runtime', () => {
  const reasons = [
    'wrong_class', 'false_positive', 'missed_person_association', 'posture_wrong',
    'phone_wrong', 'weapon_wrong', 'behavior_wrong', 'occlusion', 'bad_image', 'other',
  ] as const;
  for (const reason of reasons) {
    const record = createReviewRecord(sample({ feedback: { verdict: 'wrong', reasons: [reason] } }), {
      reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z',
    });
    assert.deepEqual(record.feedback.reasons, [reason]);
  }
  assert.throws(() => createReviewRecord(sample({
    feedback: { verdict: 'wrong', reasons: ['not_a_reason' as never] },
  }), { reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z' }), /feedback.reasons/);
});

test('wrong-label feedback requires and exports a corrected label', () => {
  const reviewed = sample({ feedback: { verdict: 'wrong', reasons: ['wrong_label'], correctedLabel: 'phone' } });
  const [exported] = exportTrainingSamples([reviewed], {
    reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z',
  });
  assert.equal(exported.trainingLabel, 'phone');
});

// --- Regression: a rejected prediction must never become its own label ---
// `trainingLabel` fell back to `prediction.label` whenever `correctedLabel` was
// absent. An operator marking a knife alert as a false positive therefore
// produced a training row that asserts "this frame contains a knife" — the
// exact opposite of the review, and a direct way to teach the error back in.

const REVIEWER = { reviewerId: 'operator-1', reviewedAt: '2026-08-27T09:00:00.000Z' } as const;

test('false positive không được xuất thành nhãn dương của chính dự đoán sai', () => {
  const rejected = sample({ feedback: { verdict: 'wrong', reasons: ['false_positive'] } });
  const [exported] = exportTrainingSamples([rejected], REVIEWER);
  assert.ok(exported, 'một false positive vẫn là dữ liệu huấn luyện hợp lệ, nhưng là mẫu âm');
  assert.equal(exported.polarity, 'negative');
  assert.equal(exported.trainingLabel, '', 'mẫu âm không có nhãn dương');
  assert.equal(exported.negativeFor, 'knife');
  assert.equal(exported.groundTruthSource, 'confirmed_false_positive');
});

test('wrong nhưng không rõ nhãn đúng thì vào hàng chờ review, không vào training', () => {
  const ambiguous = sample({ feedback: { verdict: 'wrong', reasons: ['occlusion'] } });
  const exported = exportTrainingSamples([ambiguous], REVIEWER);
  assert.deepEqual(exported, [], 'không đủ ground truth thì không được xuất');

  const { training, reviewQueue } = partitionReviewSamples([ambiguous], REVIEWER);
  assert.deepEqual(training, []);
  assert.equal(reviewQueue.length, 1);
  assert.equal(reviewQueue[0].eventId, 'event-1');
  assert.match(reviewQueue[0].reason, /ground truth/i);
});

test('verdict correct vẫn là mẫu dương với nhãn đã được xác nhận', () => {
  const confirmed = sample({ feedback: { verdict: 'correct', reasons: ['other'] } });
  const [exported] = exportTrainingSamples([confirmed], REVIEWER);
  assert.equal(exported.polarity, 'positive');
  assert.equal(exported.trainingLabel, 'knife');
  assert.equal(exported.groundTruthSource, 'confirmed_prediction');
});

test('nhãn sửa lại được ưu tiên hơn mọi lý do phủ định', () => {
  const corrected = sample({
    feedback: { verdict: 'wrong', reasons: ['false_positive', 'wrong_label'], correctedLabel: 'bottle' },
  });
  const [exported] = exportTrainingSamples([corrected], REVIEWER);
  assert.equal(exported.polarity, 'positive');
  assert.equal(exported.trainingLabel, 'bottle');
  assert.equal(exported.groundTruthSource, 'corrected_label');
});
