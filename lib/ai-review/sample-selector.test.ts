import assert from 'node:assert/strict';
import test from 'node:test';
import { selectSample, reasonWeight, DEFAULT_SELECTOR_OPTIONS } from './sample-selector.ts';
import { CANDIDATE_REASONS } from './candidate.ts';

function signals(overrides: Partial<Parameters<typeof selectSample>[0]> = {}) {
  return { label: 'knife', confidence: 0.9, threshold: 0.45, ...overrides };
}

test('collects nothing from a confident, unremarkable prediction', () => {
  const verdict = selectSample(signals());
  assert.equal(verdict.shouldCollect, false);
  assert.deepEqual([...verdict.reasons], []);
  assert.equal(verdict.priority, 0);
});

test('selects a prediction sitting on the decision threshold', () => {
  const verdict = selectSample(signals({ confidence: 0.47, threshold: 0.45 }));
  assert.equal(verdict.shouldCollect, true);
  assert.ok(verdict.reasons.includes('near_threshold'));
});

test('near_threshold respects the configured margin from both sides', () => {
  const below = selectSample(signals({ confidence: 0.40, threshold: 0.45 }), { thresholdMargin: 0.06 });
  const above = selectSample(signals({ confidence: 0.50, threshold: 0.45 }), { thresholdMargin: 0.06 });
  const outside = selectSample(signals({ confidence: 0.60, threshold: 0.45 }), { thresholdMargin: 0.06, lowConfidenceCeiling: 0 });
  assert.ok(below.reasons.includes('near_threshold'));
  assert.ok(above.reasons.includes('near_threshold'));
  assert.ok(!outside.reasons.includes('near_threshold'));
});

test('low_confidence is a separate finding from near_threshold', () => {
  // Unsure and borderline at once: two different problems, both reported.
  const both = selectSample(signals({ confidence: 0.30, threshold: 0.28 }));
  assert.ok(both.reasons.includes('near_threshold'));
  assert.ok(both.reasons.includes('low_confidence'));

  // Unsure but nowhere near the line: only the one that is true.
  const unsureOnly = selectSample(signals({ confidence: 0.30, threshold: 0.90 }));
  assert.ok(!unsureOnly.reasons.includes('near_threshold'));
  assert.ok(unsureOnly.reasons.includes('low_confidence'));
});

test('selects an operator false alarm and a repeated pattern of them', () => {
  const single = selectSample(signals({ operatorFalseAlarm: true }));
  assert.deepEqual([...single.reasons], ['user_false_alarm']);

  const repeated = selectSample(signals({ recentFalseAlarms: 3 }));
  assert.deepEqual([...repeated.reasons], ['repeated_false_positive']);

  // One rejection is not yet a pattern.
  const once = selectSample(signals({ recentFalseAlarms: 1 }));
  assert.equal(once.shouldCollect, false);
});

test('selects disagreement only when the labels actually differ', () => {
  assert.ok(selectSample(signals({ modelLabels: ['knife', 'phone'] })).reasons.includes('model_disagreement'));
  assert.equal(selectSample(signals({ modelLabels: ['knife', 'knife'] })).shouldCollect, false);
  assert.equal(selectSample(signals({ modelLabels: ['knife'] })).shouldCollect, false);
});

test('selects small and occluded objects, and ignores a zero-area box', () => {
  assert.ok(selectSample(signals({ objectAreaRatio: 0.001 })).reasons.includes('small_object'));
  assert.ok(!selectSample(signals({ objectAreaRatio: 0.2 })).reasons.includes('small_object'));
  // A zero-area box is a detector bug, not a small object; collecting it teaches
  // the model nothing.
  assert.equal(selectSample(signals({ objectAreaRatio: 0 })).shouldCollect, false);
  assert.ok(selectSample(signals({ occlusionRatio: 0.8 })).reasons.includes('occluded_object'));
  assert.ok(!selectSample(signals({ occlusionRatio: 0.1 })).reasons.includes('occluded_object'));
});

test('selects poor lighting but not an obstructed frame, which is a camera fault', () => {
  assert.ok(selectSample(signals({ frameQuality: 'too-dark' })).reasons.includes('poor_lighting'));
  assert.ok(selectSample(signals({ frameQuality: 'overexposed' })).reasons.includes('poor_lighting'));
  assert.equal(selectSample(signals({ frameQuality: 'obstructed' })).shouldCollect, false);
  assert.equal(selectSample(signals({ frameQuality: 'ok' })).shouldCollect, false);
});

test('an unmeasured signal never produces a reason', () => {
  // Every optional field absent: only the confidence-based reasons can fire, and
  // this prediction triggers none of them.
  assert.equal(selectSample(signals()).shouldCollect, false);
  assert.equal(selectSample(signals({ transient: false, posture: 'normal' })).shouldCollect, false);
});

test('refuses to grade a prediction with no usable score or label', () => {
  assert.equal(selectSample(signals({ confidence: Number.NaN })).shouldCollect, false);
  assert.equal(selectSample(signals({ threshold: Number.NaN })).shouldCollect, false);
  assert.equal(selectSample(signals({ label: '   ' })).shouldCollect, false);
});

test('is deterministic and orders reasons stably', () => {
  const input = signals({
    confidence: 0.3,
    threshold: 0.28,
    modelLabels: ['knife', 'phone'],
    occlusionRatio: 0.9,
    frameQuality: 'too-dark',
  });
  const first = selectSample(input);
  const second = selectSample(input);
  assert.deepEqual([...first.reasons], [...second.reasons]);
  assert.equal(first.priority, second.priority);
  // Declaration order, not weight order: stored rows must serialize identically
  // across runs even if a weight changes.
  assert.deepEqual([...first.reasons], [
    'near_threshold', 'low_confidence', 'model_disagreement', 'occluded_object', 'poor_lighting',
  ]);
});

test('priority is the sum of the reasons that fired', () => {
  const verdict = selectSample(signals({ operatorFalseAlarm: true, occlusionRatio: 0.9 }));
  assert.equal(verdict.priority, reasonWeight('user_false_alarm') + reasonWeight('occluded_object'));
  // An operator rejection outranks a dim frame, which is the whole point of the
  // ordering.
  assert.ok(reasonWeight('user_false_alarm') > reasonWeight('poor_lighting'));
});

test('every candidate reason carries a weight', () => {
  for (const reason of CANDIDATE_REASONS) {
    assert.equal(typeof reasonWeight(reason), 'number', `${reason} has no weight`);
    assert.ok(reasonWeight(reason) > 0, `${reason} weighs nothing`);
  }
});

test('options are overridable and the defaults are the documented ones', () => {
  assert.equal(DEFAULT_SELECTOR_OPTIONS.thresholdMargin, 0.08);
  const strict = selectSample(signals({ confidence: 0.50, threshold: 0.45 }), {
    thresholdMargin: 0.01,
    lowConfidenceCeiling: 0,
  });
  assert.equal(strict.shouldCollect, false);
});
