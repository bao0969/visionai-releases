import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewRecord, exportTrainingSamples, validateReviewSample } from './export.ts';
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
