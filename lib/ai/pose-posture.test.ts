import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPosePosture, DEFAULT_POSE_THRESHOLDS, type PoseLandmark } from './pose-posture.ts';

const FRAME = { width: 640, height: 480 };
const BOX = { x1: 200, y1: 50, x2: 400, y2: 470 };

type Joint = 'ls' | 'rs' | 'lh' | 'rh' | 'lk' | 'rk' | 'la' | 'ra';
const INDEX: Record<Joint, number> = { ls: 11, rs: 12, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };

/** 33 landmarks, all invisible except the joints given. */
type Point = readonly [number, number] | readonly [number, number, number];

function pose(joints: Partial<Record<Joint, Point>>): PoseLandmark[] {
  const out: PoseLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  for (const [name, value] of Object.entries(joints) as Array<[Joint, readonly [number, number, number?]]>) {
    out[INDEX[name]] = { x: value[0], y: value[1], visibility: value[2] ?? 0.95 };
  }
  return out;
}

// Torso: shoulders at y=100, hips at y=200 -> one torso = 100px.
const UPPER = { ls: [280, 100], rs: [320, 100], lh: [285, 200], rh: [315, 200] } as const;

test('a standing person with straight legs reads standing', () => {
  const verdict = classifyPosePosture(pose({
    ...UPPER, lk: [285, 290], rk: [315, 290], la: [285, 380], ra: [315, 380],
  }), FRAME, BOX);
  assert.equal(verdict.posture, 'standing');
  assert.equal(verdict.reason, 'standing-legs-extended');
  assert.ok(Math.abs((verdict.kneeDrop ?? 0) - 0.9) < 1e-9);
});

test('a seated person seen from the side reads sitting', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [375, 210], rk: [395, 212] }), FRAME, BOX);
  assert.equal(verdict.posture, 'sitting');
  assert.equal(verdict.reason, 'sitting-thigh-forward');
});

test('a seated person facing the lens, thighs foreshortened, reads sitting', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [283, 225], rk: [318, 228] }), FRAME, BOX);
  assert.equal(verdict.posture, 'sitting');
});

// The production defect: someone standing close to the camera, legs cut off
// by the bottom of the frame. The box heuristic called this "Ngồi" 108 times
// out of 108 in a 12 second sample. Unseen legs must not become a posture.
test('a standing person whose legs leave the frame is unknown, never sitting', () => {
  const short = { width: 640, height: 260 };
  const verdict = classifyPosePosture(pose({
    ...UPPER, lk: [285, 290], rk: [315, 290], la: [285, 380], ra: [315, 380],
  }), short, { x1: 200, y1: 50, x2: 400, y2: 260 });
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'legs-not-visible');
});

test('knees hidden behind a desk are unknown, not sitting', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [285, 215, 0.2], rk: [315, 215, 0.3] }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'legs-not-visible');
});

test('visible knees do not make a cropped person a confident sitting or standing verdict', () => {
  for (const knees of [
    { lk: [283, 225], rk: [318, 228] },
    { lk: [285, 290], rk: [315, 290] },
  ] as const) {
    const verdict = classifyPosePosture(pose({ ...UPPER, ...knees }), FRAME,
      { x1: 200, y1: 50, x2: 400, y2: FRAME.height });
    assert.equal(verdict.posture, 'unknown');
    assert.equal(verdict.reason, 'person-clipped');
  }
});

test('a crouch — thigh down, knee sharply bent — is not standing', () => {
  const verdict = classifyPosePosture(pose({
    ...UPPER, lk: [285, 280], rk: [315, 280], la: [215, 285], ra: [245, 285],
  }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'ambiguous-leg-angle');
});

// Placed between the tuned thresholds rather than at a fixed drop, so the
// test keeps asserting the gap exists whatever the next tuning moves.
test('a knee between the sitting and standing thresholds is ambiguous, not a guess', () => {
  const { sittingMaxKneeDrop, standingMinKneeDrop } = DEFAULT_POSE_THRESHOLDS;
  assert.ok(standingMinKneeDrop > sittingMaxKneeDrop, 'thresholds must leave an ambiguous band');
  const kneeY = 200 + 100 * (sittingMaxKneeDrop + standingMinKneeDrop) / 2;
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [285, kneeY], rk: [315, kneeY] }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'ambiguous-leg-angle');
});

test('sitting down and standing up pass through unknown in the ambiguous phase', () => {
  const standing = pose({ ...UPPER, lk: [285, 290], rk: [315, 290] });
  const sitting = pose({ ...UPPER, lk: [283, 225], rk: [318, 228] });
  const middleDrop = (DEFAULT_POSE_THRESHOLDS.sittingMaxKneeDrop
    + DEFAULT_POSE_THRESHOLDS.standingMinKneeDrop) / 2;
  const middle = pose({ ...UPPER, lk: [285, 200 + middleDrop * 100],
    rk: [315, 200 + middleDrop * 100] });
  const verdicts = [standing, middle, sitting, middle, standing]
    .map((landmarks) => classifyPosePosture(landmarks, FRAME, BOX).posture);
  assert.deepEqual(verdicts, ['standing', 'unknown', 'sitting', 'unknown', 'standing']);
});

test('a thigh tilted well off vertical is not called standing', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [345, 280], rk: [375, 280] }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
});

test('legs that disagree give no verdict', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [285, 290], rk: [390, 205] }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'sides-disagree');
});

test('one visible leg is enough when the other is hidden', () => {
  const verdict = classifyPosePosture(pose({ ...UPPER, lk: [285, 290], rk: [315, 290, 0.1] }), FRAME, BOX);
  assert.equal(verdict.posture, 'standing');
});

test('a torso lying flat is neither sitting nor standing', () => {
  const verdict = classifyPosePosture(pose({
    ls: [220, 300], rs: [220, 320], lh: [320, 305], rh: [320, 322], lk: [400, 310], rk: [400, 325],
  }), FRAME, { x1: 200, y1: 250, x2: 450, y2: 360 });
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'torso-not-upright');
});

test('a pose that belongs to someone outside the box is rejected', () => {
  const verdict = classifyPosePosture(pose({
    ...UPPER, lk: [285, 290], rk: [315, 290],
  }), FRAME, { x1: 420, y1: 50, x2: 600, y2: 470 });
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'pose-outside-box');
});

test('without shoulders there is no torso to measure against', () => {
  const verdict = classifyPosePosture(pose({ lh: [285, 200], rh: [315, 200], lk: [285, 290], rk: [315, 290] }), FRAME, BOX);
  assert.equal(verdict.posture, 'unknown');
  assert.equal(verdict.reason, 'no-torso');
});

test('joints placed with low visibility do not count', () => {
  const verdict = classifyPosePosture(pose({
    ls: [280, 100, 0.4], rs: [320, 100, 0.4], lh: [285, 200], rh: [315, 200], lk: [285, 290], rk: [315, 290],
  }), FRAME, BOX);
  assert.equal(verdict.reason, 'no-torso');
});
