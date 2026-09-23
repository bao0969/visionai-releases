import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTallies,
  describePoseShadow,
  EMPTY_TALLY,
  poseCrop,
  selectPoseTargets,
  tallyPoseShadow,
} from './pose-shadow.ts';
import type { PosePostureVerdict } from '../lib/ai/pose-posture.ts';

const FRAME = { width: 640, height: 480 };

test('the crop pads the box and never leaves the frame', () => {
  assert.deepEqual(poseCrop({ x1: 100, y1: 100, x2: 200, y2: 300 }, FRAME), { x: 85, y: 70, width: 130, height: 260 });
  const edge = poseCrop({ x1: 0, y1: 10, x2: 204, y2: 475 }, FRAME);
  assert.equal(edge.x, 0);
  assert.equal(edge.y, 0);
  assert.equal(edge.y + edge.height, 480);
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

test('the diagnostics line says what the worker is doing before it has data', () => {
  const base = { tally: EMPTY_TALLY, p50LatencyMs: null, lastError: null };
  assert.equal(describePoseShadow({ ...base, status: 'unavailable' }), 'Không chạy');
  assert.equal(describePoseShadow({ ...base, status: 'loading' }), 'Đang tải model pose…');
  assert.match(describePoseShadow({ ...base, status: 'failed', lastError: 'x' }), /Lỗi · x/);
  assert.match(describePoseShadow({ ...base, status: 'ready' }), /chưa có người/);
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
});
