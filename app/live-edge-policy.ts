/** HLS sync positions include the relay's segment holdback. Seeking relative
 * to the buffered end alone can discard that cushion and cause starvation. */
export function hlsCatchUpPosition(
  currentTime: number,
  syncPosition: number | null | undefined,
  ranges: readonly (readonly [number, number])[],
  maxDriftSeconds = 6,
): number | null {
  if (!Number.isFinite(currentTime) || typeof syncPosition !== 'number'
      || !Number.isFinite(syncPosition) || !Number.isFinite(maxDriftSeconds)
      || maxDriftSeconds <= 0 || syncPosition - currentTime <= maxDriftSeconds) return null;
  // Do not seek across a buffer hole or to its very end. Leave recovery to
  // the player until its recommended position has actually been buffered.
  return ranges.some(([start, end]) => Number.isFinite(start) && Number.isFinite(end)
    && start <= syncPosition && syncPosition < end) ? syncPosition : null;
}
