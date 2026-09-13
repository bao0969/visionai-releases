/**
 * Per-track confirmation timer for a condition that must hold *continuously* on
 * one tracked person: "sitting with a phone", "holding a knife", and anything
 * else alerted on per person rather than per scene.
 *
 * Three observation states, never two. The earlier phone-only version took one
 * "current owner trackId or null", which collapsed "this person is visibly not
 * holding one" and "we have no information about this person" into the same
 * value — and then treated both as harmless, because only `lastObservedAt` was
 * refreshed while the run start survived. A single positive frame followed by a
 * second of explicit negatives and one more positive frame reported a confirmed
 * continuous hold that never happened. Now:
 *
 *  - `positive` — the condition holds for this track on this frame.
 *  - `negative` — this track was observed and the condition does NOT hold.
 *    Breaks the run immediately.
 *  - `unknown`  — no usable evidence this frame (person occluded, posture
 *    unresolved, association ambiguous). Keeps the run open for at most
 *    `unknownGraceMs`, and the bridged interval is never credited as hold time.
 *
 * Every track the caller knows about should be reported every frame; a track the
 * caller omits is treated as `unknown`, not as negative evidence. Accumulated
 * time is the sum of intervals actually observed as positive, so wall-clock
 * duration and confirmed hold duration are deliberately different numbers.
 */

export type HoldObservation = 'positive' | 'negative' | 'unknown';

export type HoldTrackState = Readonly<{
  /** Hold time actually observed as positive, excluding bridged unknown gaps. */
  heldMs: number;
  firstPositiveAt: number;
  lastPositiveAt: number;
  lastObservedAt: number;
  /** Start of the current run of unknown observations, if one is open. */
  unknownSince: number | null;
}>;

export type HoldTrackerState = Readonly<{
  tracks: ReadonlyMap<number, HoldTrackState>;
}>;

export type HoldOptions = Readonly<{
  confirmMs: number;
  unknownGraceMs?: number;
  forgetMs?: number;
}>;

export type HoldEntry = Readonly<{
  trackId: number;
  heldMs: number;
  firstPositiveAt: number;
  confirmed: boolean;
  bridgingUnknown: boolean;
}>;

export type HoldUpdate = Readonly<{
  state: HoldTrackerState;
  /** Track ids whose hold is confirmed as of `now`, ascending. Every qualifying
   * person appears here; the caller must not collapse them to one. */
  confirmed: readonly number[];
  entries: ReadonlyMap<number, HoldEntry>;
}>;

export function createHoldTrackerState(): HoldTrackerState {
  return { tracks: new Map() };
}

// A little longer than the posture stabilizer's own track TTL (2000ms) so a
// person tracked continuously does not lose their confirmation progress to
// an unrelated one-frame gap, while still forgetting a track that has
// genuinely left frame.
export const DEFAULT_FORGET_MS = 2_500;
// Two to four inference cycles. Long enough to ride out one occluded frame,
// short enough that "we stopped being able to tell" cannot quietly become
// "they kept holding it".
export const DEFAULT_UNKNOWN_GRACE_MS = 400;

function resolveOptions(options: HoldOptions) {
  const { confirmMs } = options;
  if (!Number.isFinite(confirmMs) || confirmMs < 0) {
    throw new RangeError('confirmMs phải là số không âm.');
  }
  const unknownGraceMs = options.unknownGraceMs ?? DEFAULT_UNKNOWN_GRACE_MS;
  const forgetMs = options.forgetMs ?? DEFAULT_FORGET_MS;
  if (!Number.isFinite(unknownGraceMs) || unknownGraceMs < 0 || !Number.isFinite(forgetMs) || forgetMs < 0) {
    throw new RangeError('unknownGraceMs và forgetMs phải là số không âm.');
  }
  return { confirmMs, unknownGraceMs, forgetMs };
}

export function updateHoldTracker(
  previous: HoldTrackerState,
  observations: Iterable<readonly [number, HoldObservation]>,
  now: number,
  options: HoldOptions,
): HoldUpdate {
  if (!Number.isFinite(now)) throw new RangeError('now phải là số hữu hạn.');
  const { confirmMs, unknownGraceMs, forgetMs } = resolveOptions(options);
  const reported = new Map(observations);
  const tracks = new Map(previous.tracks);

  // Forget tracks that have been gone long enough to be a different person, and
  // break runs whose unknown bridge has outlasted its grace.
  for (const [trackId, entry] of tracks) {
    const goneTooLong = now - entry.lastObservedAt > forgetMs;
    const graceExhausted = entry.unknownSince !== null && now - entry.unknownSince > unknownGraceMs;
    if (goneTooLong || graceExhausted) tracks.delete(trackId);
  }

  // A track the caller did not mention carries no evidence either way, so it
  // gets the same treatment as an explicit `unknown`: the run stays open only
  // as long as the grace window allows, and the gap is never credited.
  const subjects = new Set<number>([...tracks.keys(), ...reported.keys()]);
  for (const trackId of subjects) {
    const observation = reported.get(trackId) ?? 'unknown';
    const entry = tracks.get(trackId);
    if (observation === 'negative') {
      // Positive evidence against the condition ends the run outright; nothing
      // about "they were holding it a second ago" survives an observed release.
      tracks.delete(trackId);
      continue;
    }
    if (observation === 'unknown') {
      if (entry) tracks.set(trackId, { ...entry, unknownSince: entry.unknownSince ?? now });
      continue;
    }
    if (!entry) {
      tracks.set(trackId, {
        heldMs: 0,
        firstPositiveAt: now,
        lastPositiveAt: now,
        lastObservedAt: now,
        unknownSince: null,
      });
      continue;
    }
    // A gap bridged by unknown observations is not hold time: resume the run
    // from here without crediting the interval we could not see.
    const bridged = entry.unknownSince !== null;
    const elapsed = bridged ? 0 : Math.max(0, now - entry.lastPositiveAt);
    tracks.set(trackId, {
      heldMs: entry.heldMs + elapsed,
      firstPositiveAt: entry.firstPositiveAt,
      lastPositiveAt: now,
      lastObservedAt: now,
      unknownSince: null,
    });
  }

  const entries = new Map<number, HoldEntry>();
  for (const [trackId, entry] of tracks) {
    entries.set(trackId, {
      trackId,
      heldMs: entry.heldMs,
      firstPositiveAt: entry.firstPositiveAt,
      confirmed: entry.heldMs >= confirmMs,
      bridgingUnknown: entry.unknownSince !== null,
    });
  }
  const confirmed = [...entries.values()]
    .filter((entry) => entry.confirmed)
    .map((entry) => entry.trackId)
    .sort((left, right) => left - right);
  return { state: { tracks }, confirmed, entries };
}
