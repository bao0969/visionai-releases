/**
 * Is an object in someone's hand? Asked of the pose model's hand joints, not
 * of how two boxes overlap.
 *
 * "Held" used to be box geometry alone: a phone or knife whose centre fell in
 * the upper part of a person box. That reads a ceiling seam above a seated
 * man's head as a held knife (office camera, 2026-10-12) and misses a phone
 * held low on the lap. The pose worker already measures every tracked person's
 * 33 BlazePose joints, including both wrists and three finger points per hand;
 * until now only the hips and legs were read.
 *
 * Three answers, so missing joints never change the old behaviour:
 *   - `in-hand`: a visible hand point is on or next to the object;
 *   - `away`: both hands are visible and both are clearly away from it;
 *   - `unknown`: anything else (a hand not visible, no pose), and the caller
 *     keeps its box rule.
 *
 * Distances are in person-box heights, so they mean the same at any distance
 * from the camera. A palm holding a phone covers the object, and the wrist is
 * a hand's length from the fingertips, so `in-hand` allows that much reach.
 */

import type { PoseLandmark } from './pose-posture.ts';

export type HandPoint = Readonly<{ x: number; y: number }>;

/** Wrist, pinky, index and thumb for each side, in BlazePose numbering. */
const HANDS = {
  left: [15, 17, 19, 21],
  right: [16, 18, 20, 22],
} as const;

/** Below this MediaPipe is placing a joint it cannot see. Same bar as posture. */
export const HAND_MIN_VISIBILITY = 0.5;
/** A hand point this close to the object box (in person heights) is holding it. */
export const HAND_IN_REACH = 0.10;
/** Both hands at least this far from the object box (in person heights) are not holding it. */
export const HAND_AWAY = 0.30;

export type HandEvidence = 'in-hand' | 'away' | 'unknown';

/** The visible points of each hand, one list per side; an empty list is a hand not seen. */
export function handPoints(landmarks: readonly PoseLandmark[], minVisibility = HAND_MIN_VISIBILITY): HandPoint[][] {
  if (landmarks.length < 33) return [[], []];
  return [HANDS.left, HANDS.right].map((indices) => indices
    .map((index) => landmarks[index])
    .filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.visibility >= minVisibility)
    .map((point) => ({ x: point.x, y: point.y })));
}

type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

function distanceToBox(point: HandPoint, box: Box) {
  const dx = Math.max(box.x1 - point.x, 0, point.x - box.x2);
  const dy = Math.max(box.y1 - point.y, 0, point.y - box.y2);
  return Math.hypot(dx, dy);
}

/** What the hands of a person say about one object near them. */
export function handEvidence(object: Box, hands: readonly (readonly HandPoint[])[] | null | undefined, person: Box): HandEvidence {
  if (!hands || hands.length === 0) return 'unknown';
  const height = Math.max(1, person.y2 - person.y1);
  const nearest = hands.map((points) => (points.length
    ? Math.min(...points.map((point) => distanceToBox(point, object))) / height
    : null));
  if (nearest.some((distance) => distance !== null && distance <= HAND_IN_REACH)) return 'in-hand';
  if (nearest.length >= 2 && nearest.every((distance) => distance !== null && distance >= HAND_AWAY)) return 'away';
  return 'unknown';
}
