import assert from 'node:assert/strict';
import test from 'node:test';
import { compareShadowPrediction } from './shadow-mode.ts';

test('shadow result không thay đổi production prediction', () => {
  const result = compareShadowPrediction(
    { model: 'coco-current', label: 'sitting', confidence: 0.6 },
    { model: 'pose-v2', label: 'standing', confidence: 0.9 },
  );
  assert.equal(result.production.label, 'sitting');
  assert.equal(result.shadowOnly, true);
  assert.equal(result.agreement, false);
});

test('ground truth optional được lưu để benchmark sau review', () => {
  const result = compareShadowPrediction(
    { model: 'current', label: 'sitting', confidence: 0.6 },
    { model: 'candidate', label: 'sitting', confidence: 0.8 },
    'sitting',
  );
  assert.equal(result.groundTruth, 'sitting');
  assert.equal(result.agreement, true);
});
