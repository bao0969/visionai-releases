'use client';

/**
 * How long a drawn overlay may stay on screen before it stops being true.
 *
 * Boxes are a claim about the frame underneath them. The detection loop clears
 * and redraws them every cycle, so in normal running they are never more than a
 * cycle old — but that only holds while the loop is running. A cycle that never
 * finishes leaves the last boxes painted forever: reported from production as
 * "khung vẫn đứng yên", detections sitting perfectly still over video that kept
 * moving.
 *
 * The loop cannot clean up after itself in that case, because the thing that
 * failed is the loop. So the check lives on a timer of its own, outside it, and
 * is deliberately cause-agnostic: it does not care whether inference hung, the
 * GPU device was lost or a promise was dropped. If the overlay is older than a
 * couple of cycles, it comes off.
 */

/** Cycles reschedule at 90ms on GPU and 350ms on CPU, and even the slow paths
 * come back within 250ms, so a second and a half is several missed cycles and
 * cannot be reached by a loop that is merely slow. */
export const OVERLAY_MAX_AGE_MS = 1_500;

/** Often enough that stale boxes are gone before they mislead anyone, cheap
 * enough to be irrelevant next to per-frame inference. */
export const OVERLAY_WATCHDOG_INTERVAL_MS = 500;

/**
 * @param drawnAt when the overlay was last painted, on the same monotonic clock
 *   as `now`. Zero means nothing is painted.
 */
export function isOverlayStale(drawnAt: number, now: number): boolean {
  if (!drawnAt) return false;
  if (!Number.isFinite(drawnAt) || !Number.isFinite(now)) return false;
  return now - drawnAt > OVERLAY_MAX_AGE_MS;
}
