import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTrackComparisons,
  addTallies,
  describePoseShadow,
  EMPTY_TALLY,
  isCurrentPoseResult,
  poseCrop,
  selectPoseTargets,
  tallyPoseShadow,
} from './pose-shadow.ts';
import type { PosePostureVerdict } from '../lib/ai/pose-posture.ts';

const FRAME = { width: 640, height: 480 };

test('the crop is square, contains the box and never leaves the frame', () => {
  assert.deepEqual(poseCrop({ x1: 100, y1: 100, x2: 200, y2: 300 }, FRAME), { x: 20, y: 70, width: 260, height: 260 });
  const edge = poseCrop({ x1: 0, y1: 10, x2: 204, y2: 475 }, FRAME);
  assert.equal(edge.x, 0);
  assert.equal(edge.y, 0);
  assert.equal(edge.width, edge.height);
  assert.equal(edge.y + edge.height, 480);
  const right = poseCrop({ x1: 600, y1: 120, x2: 640, y2: 320 }, FRAME);
  assert.equal(right.x + right.width, FRAME.width);
  assert.equal(right.width, right.height);
});

test('targets are the largest people big enough to resolve, capped', () => {
  const people = [
    { x1: 0, y1: 0, x2: 20, y2: 60, posture: 'sitting' as const },       // 3% of width: too narrow
    { x1: 0, y1: 0, x2: 100, y2: 40, posture: 'sitting' as const },      // 40px tall: too short
    { x1: 0, y1: 0, x2: 100, y2: 200, trackId: 7, posture: 'standing' as const },
    { x1: 0, y1: 0, x2: 200, y2: 400, trackId: 9, posture: 'sitting' as const },
  ];
  const targets = selectPoseTargets(people, FRAME, 1);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].index, 3);
  assert.equal(targets[0].trackId, 9);
  assert.equal(targets[0].heuristic, 'sitting');
  assert.equal(selectPoseTargets(people, FRAME).length, 2);
  assert.deepEqual(selectPoseTargets(people, { width: 0, height: 480 }), []);
  assert.deepEqual(selectPoseTargets([{ x1: 50, y1: 0, x2: 20, y2: 200 }], FRAME), []);
  assert.deepEqual(selectPoseTargets([{ x1: 20, y1: 0, x2: 200, y2: 500 }], FRAME), []);
  assert.equal(selectPoseTargets([{ x1: 0, y1: 100, x2: 500, y2: 300 }], FRAME).length, 1);
});

test('portrait full-body and wide lying people keep the entire box in a padded ROI', () => {
  for (const [box, frame] of [
    [{ x1: 70, y1: 20, x2: 300, y2: 620 }, { width: 360, height: 640 }],
    [{ x1: 10, y1: 190, x2: 620, y2: 400 }, FRAME],
  ] as const) {
    const targets = selectPoseTargets([{ ...box, trackId: 1 }], frame);
    assert.equal(targets.length, 1);
    const crop = targets[0].crop;
    assert.ok(crop.x <= box.x1 && crop.y <= box.y1);
    assert.ok(crop.x + crop.width >= box.x2 && crop.y + crop.height >= box.y2);
    assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.width <= frame.width && crop.y + crop.height <= frame.height);
    assert.notEqual(crop.width, crop.height);
  }
});

test('old frames, camera changes and mismatched capture times never count', () => {
  const pending = { generation: 4, frameId: 19, captureTime: 1000 };
  assert.equal(isCurrentPoseResult(pending, pending, 4, 1100), true);
  assert.equal(isCurrentPoseResult(pending, pending, 5, 1100), false);
  assert.equal(isCurrentPoseResult(pending, { ...pending, frameId: 18 }, 4, 1100), false);
  assert.equal(isCurrentPoseResult(pending, { ...pending, captureTime: 999 }, 4, 1100), false);
  assert.equal(isCurrentPoseResult(pending, pending, 4, 3000), false);
  assert.equal(isCurrentPoseResult(pending, pending, 4, 900), false);
  assert.equal(isCurrentPoseResult(null, pending, 4, 1100), false);
});

const verdict = (posture: PosePostureVerdict['posture'], reason: PosePostureVerdict['reason'] = 'legs-not-visible'): PosePostureVerdict =>
  ({ posture, reason, kneeDrop: null });

test('the tally separates agreement, both directions of disagreement and unknowns', () => {
  const tally = tallyPoseShadow([
    { heuristic: 'sitting', pose: verdict('sitting', 'sitting-thigh-forward') },
    { heuristic: 'sitting', pose: verdict('standing', 'standing-legs-extended') },
    { heuristic: 'sitting', pose: verdict('standing', 'standing-legs-extended') },
    { heuristic: 'standing', pose: verdict('sitting', 'sitting-thigh-forward') },
    { heuristic: 'unknown', pose: verdict('standing', 'standing-legs-extended') },
    { heuristic: 'sitting', pose: verdict('unknown', 'legs-not-visible') },
  ]);
  assert.equal(tally.people, 6);
  assert.equal(tally.agree, 1);
  assert.equal(tally.heuristicSitPoseStand, 2);
  assert.equal(tally.heuristicStandPoseSit, 1);
  assert.equal(tally.poseOnly, 1);
  assert.equal(tally.poseUnknown, 1);
  assert.equal(tally.unknownReasons['legs-not-visible'], 1);
});

test('tallies accumulate, reasons included', () => {
  const a = tallyPoseShadow([{ heuristic: 'sitting', pose: verdict('unknown', 'no-torso') }]);
  const b = tallyPoseShadow([{ heuristic: 'sitting', pose: verdict('unknown', 'no-torso') }]);
  const sum = addTallies(addTallies(EMPTY_TALLY, a), b);
  assert.equal(sum.people, 2);
  assert.equal(sum.unknownReasons['no-torso'], 2);
});

test('comparison stays separate for multiple tracks and a new ID after a switch', () => {
  const first = addTrackComparisons(new Map(), [
    { trackId: 1, heuristic: 'standing', pose: verdict('standing', 'standing-legs-extended') },
    { trackId: 2, heuristic: 'unknown', pose: verdict('sitting', 'sitting-thigh-forward') },
    { trackId: null, heuristic: 'sitting', pose: verdict('standing', 'standing-legs-extended') },
  ], 40);
  const next = addTrackComparisons(first, [
    { trackId: 1, heuristic: 'standing', pose: verdict('sitting', 'sitting-thigh-forward') },
    { trackId: 3, heuristic: 'unknown', pose: verdict('unknown', 'legs-not-visible') },
  ], 50);
  assert.deepEqual([...next.keys()], [1, 2, 3]);
  assert.deepEqual([next.get(1)?.agreements, next.get(1)?.disagreements, next.get(1)?.samples], [1, 1, 2]);
  assert.equal(next.get(1)?.totalLatencyMs, 90);
  assert.equal(next.get(2)?.resolvedUnknowns, 1);
  assert.equal(next.get(3)?.candidateUnknowns, 1);
  assert.equal(first.get(1)?.samples, 1, 'earlier snapshot is immutable');
});

test('the diagnostics line says what the worker is doing before it has data', () => {
  const base = { tally: EMPTY_TALLY, p50LatencyMs: null, lastError: null };
  assert.equal(describePoseShadow({ ...base, status: 'unavailable' }), 'Không chạy · ưu tiên khi còn mới · không có thì dùng hộp');
  assert.equal(describePoseShadow({ ...base, status: 'loading' }), 'Đang tải model pose… · ưu tiên khi còn mới · không có thì dùng hộp');
  assert.match(describePoseShadow({ ...base, status: 'loading', retryInMs: 12_000 }), /Chờ thử lại pose 12s/);
  assert.match(describePoseShadow({ ...base, status: 'failed', lastError: 'x' }), /Lỗi · x/);
  assert.match(describePoseShadow({ ...base, status: 'ready' }), /chưa có người/);
  assert.match(describePoseShadow({ ...base, status: 'ready', timeouts: 1, errors: 2 }), /timeout 1 · lỗi 2/);
});

test('the diagnostics line leads with the disagreement that was reported', () => {
  const tally = tallyPoseShadow([
    { heuristic: 'sitting', pose: verdict('standing', 'standing-legs-extended') },
    { heuristic: 'sitting', pose: verdict('sitting', 'sitting-thigh-forward') },
    { heuristic: 'sitting', pose: verdict('unknown', 'legs-not-visible') },
  ]);
  const line = describePoseShadow({ status: 'ready', tally, p50LatencyMs: 42, lastError: null });
  assert.match(line, /khớp 1\/2/);
  assert.match(line, /heuristic Ngồi→pose Đứng 1/);
  assert.match(line, /chủ yếu không thấy chân/);
  assert.match(line, /p50 42ms/);
  assert.match(line, /ưu tiên khi còn mới · không có thì dùng hộp/);
});
