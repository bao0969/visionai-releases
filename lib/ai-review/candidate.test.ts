import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyReview,
  isReviewed,
  isReviewerStatus,
  validateCandidateSample,
  type CandidateSample,
} from './candidate.ts';

function candidate(overrides: Partial<CandidateSample> = {}): CandidateSample {
  return {
    id: 'candidate-1',
    createdAt: '2026-09-18T08:00:00.000Z',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
    prediction: { model: 'knife', modelVersion: 'knife@sha256:abcd', label: 'knife', confidence: 0.54, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    evidence: {},
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4 },
    review: { status: 'pending' },
    privacy: { audioIncluded: false, anonymized: false },
    ...overrides,
  };
}

test('a well-formed pending candidate validates', () => {
  assert.deepEqual(validateCandidateSample(candidate()), []);
});

test('a pending candidate may not claim a review time', () => {
  // This is how an unreviewed sample later reads as reviewed.
  const errors = validateCandidateSample(candidate({
    review: { status: 'pending', reviewedAt: '2026-09-18T08:05:00.000Z' },
  }));
  assert.ok(errors.some((error) => error.path === 'review.reviewedAt'));
});

test('a reviewed candidate must say when it was reviewed', () => {
  const errors = validateCandidateSample(candidate({ review: { status: 'accepted' } }));
  assert.ok(errors.some((error) => error.path === 'review.reviewedAt'));
});

test('a corrected label is only valid on a rejection', () => {
  const onAccepted = validateCandidateSample(candidate({
    review: { status: 'accepted', reviewedAt: '2026-09-18T08:05:00.000Z', correctedLabel: 'not_knife' },
  }));
  assert.ok(onAccepted.some((error) => error.path === 'review.correctedLabel'));

  const onRejected = validateCandidateSample(candidate({
    review: { status: 'rejected', reviewedAt: '2026-09-18T08:05:00.000Z', correctedLabel: 'not_knife' },
  }));
  assert.deepEqual(onRejected, []);
});

test('a candidate must carry at least one known reason', () => {
  assert.ok(validateCandidateSample(candidate({ hardExampleReasons: [] }))
    .some((error) => error.path === 'hardExampleReasons'));
  assert.ok(validateCandidateSample(candidate({
    // A reason nothing measures must not be storable.
    hardExampleReasons: ['looks_suspicious' as never],
  })).some((error) => error.path === 'hardExampleReasons'));
});

test('confidence and threshold must be real scores', () => {
  for (const value of [Number.NaN, -0.1, 1.5]) {
    const errors = validateCandidateSample(candidate({
      prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: value, threshold: 0.45 },
    }));
    assert.ok(errors.some((error) => error.path === 'prediction.confidence'), `${value} was accepted`);
  }
});

test('provenance is required, so a sample always knows which model asked', () => {
  const errors = validateCandidateSample(candidate({
    prediction: { model: '', modelVersion: '', label: 'knife', confidence: 0.5, threshold: 0.45 },
  }));
  assert.ok(errors.some((error) => error.path === 'prediction.model'));
  assert.ok(errors.some((error) => error.path === 'prediction.modelVersion'));
});

test('a pending candidate is not reviewed, and neither is an ignored one', () => {
  assert.equal(isReviewed(candidate()), false);
  assert.equal(isReviewed(candidate({ review: { status: 'ignored', reviewedAt: '2026-09-18T08:05:00.000Z' } })), false);
  assert.equal(isReviewed(candidate({ review: { status: 'accepted', reviewedAt: '2026-09-18T08:05:00.000Z' } })), true);
  assert.equal(isReviewed(candidate({ review: { status: 'rejected', reviewedAt: '2026-09-18T08:05:00.000Z' } })), true);
});

test('a reviewer may not set pending', () => {
  assert.equal(isReviewerStatus('pending'), false);
  assert.throws(
    () => applyReview(candidate(), { status: 'pending' as never, reviewedAt: '2026-09-18T08:05:00.000Z' }),
    TypeError,
  );
});

test('accepting records the decision without touching the prediction', () => {
  const reviewed = applyReview(candidate(), { status: 'accepted', reviewedAt: '2026-09-18T08:05:00.000Z' });
  assert.equal(reviewed.review.status, 'accepted');
  assert.equal(reviewed.review.reviewedAt, '2026-09-18T08:05:00.000Z');
  assert.equal(reviewed.review.correctedLabel, undefined);
  // The prediction is untouched: accepting does not turn it into a label here,
  // it only records that a human agreed.
  assert.deepEqual(reviewed.prediction, candidate().prediction);
});

test('rejecting with a corrected label keeps both, and they stay distinct', () => {
  const reviewed = applyReview(candidate(), {
    status: 'rejected', correctedLabel: '  not_knife  ', reviewedAt: '2026-09-18T08:05:00.000Z',
  });
  assert.equal(reviewed.review.correctedLabel, 'not_knife');
  assert.equal(reviewed.prediction.label, 'knife');
});

test('a corrected label is refused on anything but a rejection', () => {
  for (const status of ['accepted', 'ignored'] as const) {
    assert.throws(
      () => applyReview(candidate(), { status, correctedLabel: 'not_knife', reviewedAt: '2026-09-18T08:05:00.000Z' }),
      TypeError,
      `${status} accepted a corrected label`,
    );
  }
});

test('a correction that repeats the predicted label is refused', () => {
  // "Wrong, and the right answer is the thing I just called wrong" is not a
  // correction; taking it would re-import the false positive as ground truth.
  assert.throws(
    () => applyReview(candidate(), { status: 'rejected', correctedLabel: 'KNIFE', reviewedAt: '2026-09-18T08:05:00.000Z' }),
    TypeError,
  );
});

test('ignoring is a decision, and carries no label', () => {
  const reviewed = applyReview(candidate(), { status: 'ignored', reviewedAt: '2026-09-18T08:05:00.000Z' });
  assert.equal(reviewed.review.status, 'ignored');
  assert.equal(reviewed.review.correctedLabel, undefined);
  assert.equal(isReviewed(reviewed), false);
  assert.deepEqual(validateCandidateSample(reviewed), []);
});

test('review reasons are de-duplicated, trimmed and sorted', () => {
  const reviewed = applyReview(candidate(), {
    status: 'rejected',
    reasons: [' occlusion ', 'occlusion', 'bad_image', ''],
    note: '  ảnh quá tối  ',
    reviewedAt: '2026-09-18T08:05:00.000Z',
  });
  assert.deepEqual([...(reviewed.review.reasons ?? [])], ['bad_image', 'occlusion']);
  assert.equal(reviewed.review.note, 'ảnh quá tối');
});

test('an invalid review time is refused', () => {
  assert.throws(() => applyReview(candidate(), { status: 'accepted', reviewedAt: 'not-a-date' }), TypeError);
});
