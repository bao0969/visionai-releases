/**
 * One posture claim per person from two sources: body joints when the pose
 * model can see them, the person box when it cannot.
 *
 * The box heuristic (`inferCoarsePosture`) reads a height/width ratio. Joints
 * answer the question it is guessing at — is the thigh vertical or forward —
 * and say "unknown" when they cannot see it, so the order is fixed: a decided
 * pose verdict wins, otherwise the box answers as before. Measured through the
 * production detector, crop and classifier on POLAR (see
 * docs/measurement-status.md for the numbers and what they do not show).
 *
 * Pose output that is missing, stale or from another camera run never reaches
 * this function as anything but `null`, and `null` means "box only" — exactly
 * the behaviour before pose existed. Pose can therefore only move a claim when
 * it has looked at that person within the last few seconds.
 */

import type { PosePostureVerdict } from './pose-posture.ts';

export type PostureClaim = 'sitting' | 'standing' | 'unknown';

/** A pose verdict about one tracked person, stamped with the capture time of
 * the frame it was measured on. */
export type TrackPoseVerdict = Readonly<{ verdict: PosePostureVerdict; observedAt: number }>;

/** Pose is sampled at most once a second (POSE_MIN_INTERVAL_MS). A verdict
 * older than two and a half samples describes someone who may have stood up or
 * sat down since; past this the box answers alone. */
export const POSE_VERDICT_MAX_AGE_MS = 2_500;

export type PostureSource =
  /** No usable pose verdict: the box heuristic, as before pose existed. */
  | 'box'
  /** The pose model saw hips, knees and the thigh angle and decided. */
  | 'pose'
  /** The pose model saw a torso tilted past upright: lying or folded over,
   * which is neither sitting nor standing, whatever shape the box has. */
  | 'pose-not-upright';

export type FusedPosture = Readonly<{ posture: PostureClaim; source: PostureSource }>;

export function freshPoseVerdict(
  sample: TrackPoseVerdict | null | undefined,
  now: number,
  maxAgeMs = POSE_VERDICT_MAX_AGE_MS,
): PosePostureVerdict | null {
  if (!sample || !Number.isFinite(now) || !Number.isFinite(sample.observedAt)) return null;
  const age = now - sample.observedAt;
  // A verdict from the future is a clock that moved, not a fresh answer.
  if (age < 0 || age > maxAgeMs) return null;
  return sample.verdict;
}

export function fusePosture(
  box: PostureClaim,
  pose: TrackPoseVerdict | null | undefined,
  now: number,
): FusedPosture {
  const verdict = freshPoseVerdict(pose, now);
  if (!verdict) return { posture: box, source: 'box' };
  if (verdict.posture !== 'unknown') return { posture: verdict.posture, source: 'pose' };
  if (verdict.reason === 'torso-not-upright') return { posture: 'unknown', source: 'pose-not-upright' };
  return { posture: box, source: 'box' };
}
