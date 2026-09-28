/**
 * Sitting or standing from body joints, not from the shape of a box.
 *
 * The box heuristic (`inferCoarsePosture`) reads a height/width ratio, and one
 * threshold cannot serve every distance: measured on the production camera,
 * people standing close to the lens produced ratios of 2.17-2.23 because the
 * frame cut their legs off, while an earlier report had someone *sitting* at
 * 2.17. Visible joints can supply better geometric evidence than box shape;
 * missing or unreliable joints must leave the posture unknown. A camera angle
 * can still make 2D joints ambiguous, so this remains a shadow candidate.
 *
 * Input is MediaPipe's 33-point BlazePose layout in frame pixels. Only
 * shoulders, hips, knees and ankles are used.
 *
 * Thresholds are tuned on POLAR; see DEFAULT_POSE_THRESHOLDS for how, and for
 * what that does and does not show.
 */

export type PoseLandmark = Readonly<{ x: number; y: number; visibility: number }>;

export type PosePostureReason =
  | 'standing-legs-extended'
  | 'sitting-thigh-forward'
  /** The pose model found no body in the crop at all. */
  | 'no-pose-found'
  | 'no-torso'
  | 'torso-not-upright'
  | 'pose-outside-box'
  | 'person-clipped'
  | 'legs-not-visible'
  | 'ambiguous-leg-angle'
  | 'sides-disagree';

export type PosePostureVerdict = Readonly<{
  posture: 'sitting' | 'standing' | 'unknown';
  reason: PosePostureReason;
  /** Knee drop below the hip in torso lengths, for the side(s) that decided. */
  kneeDrop: number | null;
}>;

const LANDMARK = {
  leftShoulder: 11, rightShoulder: 12,
  leftHip: 23, rightHip: 24,
  leftKnee: 25, rightKnee: 26,
  leftAnkle: 27, rightAnkle: 28,
} as const;

export type PosePostureThresholds = Readonly<{
  /** MediaPipe still places joints it cannot see, with low visibility. Below
   * this they are inventions and must not decide anything. */
  minJointVisibility: number;
  /** Standing: the knee hangs most of a torso length below the hip. A thigh is
   * roughly as long as a torso, so a vertical one drops ~0.8-1.0 torsos. */
  standingMinKneeDrop: number;
  /** Sitting: the thigh runs forward, sideways or toward the lens, so the knee
   * sits level with the hip or only a little below it. */
  sittingMaxKneeDrop: number;
  /** A standing thigh is close to vertical. */
  standingMaxThighTiltDeg: number;
  /** A standing leg is close to straight. Only checked when the ankle is seen. */
  standingMinKneeAngleDeg: number;
  /** Past this the torso is lying or folded over, where neither label applies. */
  maxTorsoTiltDeg: number;
}>;

/**
 * Tuned for MediaPipe Pose Landmarker **full** (the model in app/pose-assets.ts);
 * thresholds do not transfer between model variants, because each scores joint
 * visibility differently. Grid-searched on POLAR val (5,760 combinations, 7,065
 * people) for the highest sit recall with accuracy >= 95% and
 * standing-read-as-sitting <= 2%, then scored once on POLAR test:
 * coverage 66.4%, accuracy 95.2%, sit recall 62.8%, standing read as sitting
 * 1.6% (1.1% with legs cut off by the frame edge). The box heuristic reads 41.1%
 * of standing people as sitting on the same set, 75% with legs cut off.
 *
 * Loosening trades errors for recall up to a ceiling of ~68% sit recall — the
 * rest are people whose joints cannot be seen. POLAR is eye-level stock
 * photography, not ceiling CCTV; none of this is a camera measurement.
 */
export const DEFAULT_POSE_THRESHOLDS: PosePostureThresholds = {
  minJointVisibility: 0.5,
  standingMinKneeDrop: 0.5,
  sittingMaxKneeDrop: 0.45,
  standingMaxThighTiltDeg: 35,
  standingMinKneeAngleDeg: 150,
  maxTorsoTiltDeg: 60,
};

type Point = Readonly<{ x: number; y: number }>;
type Frame = Readonly<{ width: number; height: number }>;
type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

function visible(point: PoseLandmark | undefined, frame: Frame, t: PosePostureThresholds): point is PoseLandmark {
  return !!point
    && point.visibility >= t.minJointVisibility
    && point.x >= 0 && point.x <= frame.width
    && point.y >= 0 && point.y <= frame.height;
}

function midpoint(points: readonly Point[]): Point | null {
  if (!points.length) return null;
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Angle of a→b away from straight down, in degrees (image y grows downward). */
function tiltFromVertical(a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.abs(Math.atan2(dx, dy) * 180 / Math.PI);
}

function jointAngle(a: Point, joint: Point, c: Point) {
  const v1 = { x: a.x - joint.x, y: a.y - joint.y };
  const v2 = { x: c.x - joint.x, y: c.y - joint.y };
  const denom = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y);
  if (denom === 0) return 180;
  const cos = Math.min(1, Math.max(-1, (v1.x * v2.x + v1.y * v2.y) / denom));
  return Math.acos(cos) * 180 / Math.PI;
}

type SideVerdict = Readonly<{ posture: 'sitting' | 'standing' | 'unknown'; drop: number | null }>;

function judgeSide(
  hip: PoseLandmark | undefined,
  knee: PoseLandmark | undefined,
  ankle: PoseLandmark | undefined,
  torso: number,
  frame: Frame,
  t: PosePostureThresholds,
): SideVerdict | null {
  if (!visible(hip, frame, t) || !visible(knee, frame, t)) return null;
  const drop = (knee.y - hip.y) / torso;
  if (drop <= t.sittingMaxKneeDrop) return { posture: 'sitting', drop };
  if (drop >= t.standingMinKneeDrop && tiltFromVertical(hip, knee) <= t.standingMaxThighTiltDeg) {
    // A bent knee under a vertical thigh is a crouch or a step, not standing.
    if (visible(ankle, frame, t) && jointAngle(hip, knee, ankle) < t.standingMinKneeAngleDeg) {
      return { posture: 'unknown', drop };
    }
    return { posture: 'standing', drop };
  }
  return { posture: 'unknown', drop };
}

export function classifyPosePosture(
  landmarks: readonly PoseLandmark[],
  frame: Frame,
  /** The detector's person box. The pose must belong to it: a crop can hold a
   * second person, and MediaPipe will happily return that one instead. */
  box: Box,
  t: PosePostureThresholds = DEFAULT_POSE_THRESHOLDS,
): PosePostureVerdict {
  const shoulders = [landmarks[LANDMARK.leftShoulder], landmarks[LANDMARK.rightShoulder]]
    .filter((p): p is PoseLandmark => visible(p, frame, t));
  const hips = [landmarks[LANDMARK.leftHip], landmarks[LANDMARK.rightHip]]
    .filter((p): p is PoseLandmark => visible(p, frame, t));
  const shoulderMid = midpoint(shoulders);
  const hipMid = midpoint(hips);
  if (!shoulderMid || !hipMid) return { posture: 'unknown', reason: 'no-torso', kneeDrop: null };

  if (hipMid.x < box.x1 || hipMid.x > box.x2 || hipMid.y < box.y1 || hipMid.y > box.y2) {
    return { posture: 'unknown', reason: 'pose-outside-box', kneeDrop: null };
  }
  const torso = distance(shoulderMid, hipMid);
  if (torso <= 0) return { posture: 'unknown', reason: 'no-torso', kneeDrop: null };
  if (tiltFromVertical(shoulderMid, hipMid) > t.maxTorsoTiltDeg) {
    return { posture: 'unknown', reason: 'torso-not-upright', kneeDrop: null };
  }

  const sides = [
    judgeSide(landmarks[LANDMARK.leftHip], landmarks[LANDMARK.leftKnee], landmarks[LANDMARK.leftAnkle], torso, frame, t),
    judgeSide(landmarks[LANDMARK.rightHip], landmarks[LANDMARK.rightKnee], landmarks[LANDMARK.rightAnkle], torso, frame, t),
  ].filter((side): side is SideVerdict => side !== null);

  if (!sides.length) return { posture: 'unknown', reason: 'legs-not-visible', kneeDrop: null };

  const decided = sides.filter((side) => side.posture !== 'unknown');
  if (!decided.length) {
    return { posture: 'unknown', reason: 'ambiguous-leg-angle', kneeDrop: sides[0].drop };
  }
  const postures = new Set(decided.map((side) => side.posture));
  if (postures.size > 1) return { posture: 'unknown', reason: 'sides-disagree', kneeDrop: null };

  // A detector box touching the image boundary does not establish that the
  // full body is visible. Even plausible knees may belong to a cropped pose.
  // This guard affects the shadow opinion only; production uses bbox geometry.
  if (box.x1 <= 0 || box.y1 <= 0 || box.x2 >= frame.width || box.y2 >= frame.height) {
    return { posture: 'unknown', reason: 'person-clipped', kneeDrop: null };
  }

  const posture = decided[0].posture;
  const kneeDrop = decided.reduce((sum, side) => sum + (side.drop ?? 0), 0) / decided.length;
  return {
    posture,
    reason: posture === 'standing' ? 'standing-legs-extended' : 'sitting-thigh-forward',
    kneeDrop,
  };
}
