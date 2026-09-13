/**
 * The "sitting + holding phone" confirmation timer.
 *
 * Fixes root cause item #2 in reports/behavior-accuracy-audit-20260904.md: the
 * production alert path previously used one scene-global timer
 * (`temporalRef.current.phoneSince`) for the "someone is sitting with a phone"
 * condition. With more than one person in frame, a different sitting/non-sitting
 * person on any given frame could reset or extend the confirmation window for a
 * person who has nothing to do with the phone being evaluated, corrupting the
 * timer's meaning. The timer is now keyed on the phone owner's stabilized
 * posture track (`lib/ai/posture-stabilizer.ts` stamps `trackId` on every people
 * box), and state expires for tracks that have not been observed recently, so it
 * cannot accumulate on tracks that are no longer relevant.
 *
 * The mechanism turned out to be identical for knife-holding, so it lives in
 * `lib/ai/track-hold-tracker.ts`; this module is the phone-named view of it.
 */
export {
  createHoldTrackerState as createPhoneHoldTrackerState,
  updateHoldTracker as updatePhoneHoldTracker,
  DEFAULT_FORGET_MS,
  DEFAULT_UNKNOWN_GRACE_MS,
} from './track-hold-tracker.ts';
export type {
  HoldEntry as PhoneHoldEntry,
  HoldObservation as PhoneHoldObservation,
  HoldOptions as PhoneHoldOptions,
  HoldTrackState as PhoneHoldTrackState,
  HoldTrackerState as PhoneHoldTrackerState,
  HoldUpdate as PhoneHoldUpdate,
} from './track-hold-tracker.ts';
