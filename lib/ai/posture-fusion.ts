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

type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

/** Near the bottom of the view, a short box can show only part of a person. */
export function isLowPartialPersonBox(box: Box, frame: Readonly<{ height: number }>): boolean {
  return frame.height > 0 && box.y2 >= frame.height * 0.9 && box.y2 - box.y1 <= frame.height / 3;
}

/** A pose verdict about one tracked person, stamped with the capture time of
 * the frame it was measured on and the person box it was measured in. */
export type TrackPoseVerdict = Readonly<{ verdict: PosePostureVerdict; observedAt: number; box?: Box }>;

/** Pose is sampled about once a second, and on a slow CPU a run plus its
 * back-off can stretch the gap to about three seconds (measured: ~390ms per
 * batch on a busy office PC). Past this age the box answers alone. A verdict
 * younger than this can still be dropped early: see POSE_SHAPE_CHANGE_RATIO. */
export const POSE_VERDICT_MAX_AGE_MS = 3_500;

/** Standing up or sitting down changes the person box's height by far more
 * than this; walking, turning or gesturing mostly does not. A verdict measured
 * on a box whose height has since changed by more than this share describes a
 * posture the person may have left, so it is not used. */
export const POSE_SHAPE_CHANGE_RATIO = 0.2;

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

/** Whether the person still has the shape the verdict was measured on. */
export function sameBodyShape(then: Box | undefined, now: Box | undefined): boolean {
  if (!then || !now) return true;
  const before = then.y2 - then.y1;
  const after = now.y2 - now.y1;
  if (!(before > 0) || !(after > 0)) return false;
  return Math.abs(after - before) / before <= POSE_SHAPE_CHANGE_RATIO;
}

export function fusePosture(
  box: PostureClaim,
  pose: TrackPoseVerdict | null | undefined,
  now: number,
  /** The person box this frame. When given, a verdict measured on a markedly
   * different box shape is ignored. */
  currentBox?: Box,
): FusedPosture {
  const verdict = pose && sameBodyShape(pose.box, currentBox) ? freshPoseVerdict(pose, now) : null;
  if (!verdict) return { posture: box, source: 'box' };
  if (verdict.posture !== 'unknown') return { posture: verdict.posture, source: 'pose' };
  if (verdict.reason === 'torso-not-upright') return { posture: 'unknown', source: 'pose-not-upright' };
  return { posture: box, source: 'box' };
}
