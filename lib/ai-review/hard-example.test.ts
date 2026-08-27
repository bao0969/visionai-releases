import assert from 'node:assert/strict';
import test from 'node:test';
import { detectHardExampleReasons } from './hard-example.ts';
import type { ReviewSample } from './types.ts';

function sample(overrides: Partial<ReviewSample> = {}): ReviewSample {
  return {
    eventId: 'event-1',
    cameraId: 'camera-1',
    observedAt: '2026-08-27T08:00:00.000Z',
    model: { name: 'weapon-detector', version: '1.2.0' },
    prediction: { label: 'knife', confidence: 0.76, threshold: 0.75 },
    ...overrides,
  };
}

test('marks confidence near the decision threshold as a hard example', () => {
  assert.deepEqual(detectHardExampleReasons(sample(), { thresholdMargin: 0.02 }), ['near_threshold']);
  assert.deepEqual(detectHardExampleReasons(sample({ prediction: { label: 'knife', confidence: 0.8, threshold: 0.75 } }), { thresholdMargin: 0.02 }), []);
});

test('finds disagreement, transient objects, abnormal posture, and user false alarms', () => {
  const hard = sample({
    prediction: { label: 'knife', confidence: 0.9, threshold: 0.75 },
    signals: {
      modelLabels: ['knife', 'phone'],
      transient: true,
      posture: 'abnormal',
    },
    feedback: { verdict: 'wrong', reasons: ['false_alarm'] },
  });
  assert.deepEqual(detectHardExampleReasons(hard), [
    'model_disagreement', 'transient_object', 'abnormal_posture', 'user_false_alarm',
  ]);
});
