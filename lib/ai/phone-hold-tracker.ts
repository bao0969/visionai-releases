/**
 * Per-track confirmation timers for the "sitting + holding phone" alert.
 *
 * Fixes root cause item #2 in reports/behavior-accuracy-audit-20260904.md:
 * the production alert path previously used one scene-global timer
 * (`temporalRef.current.phoneSince`) for the "someone is sitting with a
 * phone" condition. With more than one person in frame, a different
 * sitting/non-sitting person on any given frame could reset or extend the
 * confirmation window for a person who has nothing to do with the phone
 * being evaluated, corrupting the timer's meaning. This module keys the
 * confirmation timer on the phone owner's stabilized posture track
 * (`lib/ai/posture-stabilizer.ts` already stamps `trackId` on every people
 * box), and expires state for tracks that have not observed a sitting-phone
 * frame recently, so it cannot accumulate on tracks that are no longer
 * relevant.
 */

export type PhoneHoldTrackState = Readonly<{
  since: number;
  lastObservedAt: number;
}>;

export type PhoneHoldTrackerState = Readonly<{
  tracks: ReadonlyMap<number, PhoneHoldTrackState>;
}>;

export function createPhoneHoldTrackerState(): PhoneHoldTrackerState {
  return { tracks: new Map() };
}

// A little longer than the posture stabilizer's own track TTL (2000ms) so a
// person tracked continuously does not lose their confirmation progress to
// an unrelated one-frame gap, while still forgetting a track that has
// genuinely left frame.
const TRACK_FORGET_MS = 2_500;

/**
 * `sittingOwnerTrackId` is the trackId of the person currently associated
 * with a held phone while sitting (or null/undefined if no such person
 * exists this frame — see `classifyPhoneUse`/`associatePhonesToPeople` in
 * app/vision.ts, which already resolve phone-to-person association; this
 * module only adds a per-track timer on top of that existing resolution).
 * Returns whether the condition has now been observed continuously on that
 * same track for at least `confirmMs`, plus the updated tracker state.
 */
export function updatePhoneHoldTracker(
  previous: PhoneHoldTrackerState,
  sittingOwnerTrackId: number | null | undefined,
  now: number,
  confirmMs: number,
): { state: PhoneHoldTrackerState; confirmed: boolean; sinceMs: number } {
  const tracks = new Map(previous.tracks);
  for (const [trackId, entry] of tracks) {
    if (now - entry.lastObservedAt > TRACK_FORGET_MS) tracks.delete(trackId);
  }

  if (sittingOwnerTrackId === null || sittingOwnerTrackId === undefined) {
    return { state: { tracks }, confirmed: false, sinceMs: 0 };
  }

  const existing = tracks.get(sittingOwnerTrackId);
  const since = existing ? existing.since : now;
  tracks.set(sittingOwnerTrackId, { since, lastObservedAt: now });
  const elapsed = now - since;
  return { state: { tracks }, confirmed: elapsed >= confirmMs, sinceMs: since };
}
