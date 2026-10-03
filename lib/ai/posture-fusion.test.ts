import assert from 'node:assert/strict';
import test from 'node:test';
import { fusePosture, POSE_VERDICT_MAX_AGE_MS, type TrackPoseVerdict } from './posture-fusion.ts';

const verdict = (
  posture: 'sitting' | 'standing' | 'unknown',
  reason: TrackPoseVerdict['verdict']['reason'],
  observedAt = 1_000,
): TrackPoseVerdict => ({ verdict: { posture, reason, kneeDrop: null }, observedAt });

test('không có pose thì hộp quyết định như trước', () => {
  assert.deepEqual(fusePosture('sitting', null, 1_000), { posture: 'sitting', source: 'box' });
  assert.deepEqual(fusePosture('unknown', undefined, 1_000), { posture: 'unknown', source: 'box' });
});

test('pose đã quyết định thì thắng hộp, kể cả khi hộp chưa rõ', () => {
  // The production defect: an upright person with arms out reads as sitting.
  assert.deepEqual(fusePosture('sitting', verdict('standing', 'standing-legs-extended'), 1_500),
    { posture: 'standing', source: 'pose' });
  assert.deepEqual(fusePosture('unknown', verdict('sitting', 'sitting-thigh-forward'), 1_500),
    { posture: 'sitting', source: 'pose' });
});

test('pose chưa rõ vì không thấy chân thì hộp vẫn quyết định', () => {
  for (const reason of ['legs-not-visible', 'no-pose-found', 'ambiguous-leg-angle', 'person-clipped'] as const) {
    assert.deepEqual(fusePosture('sitting', verdict('unknown', reason), 1_500),
      { posture: 'sitting', source: 'box' }, reason);
  }
});

test('thân người nằm/cúi gập không phải ngồi, dù hộp thấp và rộng', () => {
  assert.deepEqual(fusePosture('sitting', verdict('unknown', 'torso-not-upright'), 1_500),
    { posture: 'unknown', source: 'pose-not-upright' });
});

test('verdict cũ hoặc từ tương lai không được dùng', () => {
  const sample = verdict('standing', 'standing-legs-extended', 1_000);
  assert.equal(fusePosture('sitting', sample, 1_000 + POSE_VERDICT_MAX_AGE_MS).source, 'pose');
  assert.deepEqual(fusePosture('sitting', sample, 1_001 + POSE_VERDICT_MAX_AGE_MS), { posture: 'sitting', source: 'box' });
  assert.deepEqual(fusePosture('sitting', sample, 999), { posture: 'sitting', source: 'box' });
});

test('verdict đo trên dáng hộp khác hẳn (đứng lên/ngồi xuống) không được dùng', () => {
  const measured = { x1: 100, y1: 100, x2: 200, y2: 400 };
  const sample = { ...verdict('standing', 'standing-legs-extended', 1_000), box: measured };
  // Same person, moved and jittered a little: still the verdict's posture.
  assert.equal(fusePosture('sitting', sample, 1_500, { x1: 130, y1: 110, x2: 230, y2: 420 }).source, 'pose');
  // Box height dropped by a third: they sat down; the old verdict is void.
  assert.deepEqual(fusePosture('sitting', sample, 1_500, { x1: 100, y1: 200, x2: 220, y2: 400 }),
    { posture: 'sitting', source: 'box' });
});
