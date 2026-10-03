import type { PersonTrackerState } from './person-tracker.ts';
import { createPersonTracker, trackedIds, updatePersonTracker } from './person-tracker.ts';
import type { PostureState, TemporalPostureState } from './temporal-state.ts';
import { createPostureState, updatePostureState } from './temporal-state.ts';
import { fusePosture, type PostureSource, type TrackPoseVerdict } from './posture-fusion.ts';

/** Minimal shape this module needs from app/vision.ts's `Detection`, kept
 * decoupled so lib/ai does not import from app/. `classId` follows the same
 * convention as `inferCoarsePosture()`: 0 = sitting ("Ngồi"), 1 = standing
 * ("Đứng"). */
export type PostureDetection = Readonly<{
  x1: number; y1: number; x2: number; y2: number; score: number;
  classId: number; label: string; trackId?: number;
  /** Three-state posture claim from `inferCoarsePosture`. Absent on detections
   * produced before the field existed, which fall back to the classId encoding. */
  posture?: 'sitting' | 'standing' | 'unknown';
  /** Set on the output: what the box heuristic alone said this frame, before
   * pose and smoothing. Diagnostics compare pose against this. */
  boxPosture?: 'sitting' | 'standing' | 'unknown';
  /** Set on the output: which source decided this frame's raw claim. */
  postureSource?: PostureSource;
}>;

/** Pose verdict for a track, or null when pose has nothing fresh about them.
 * `index` is the person's position in this frame's detections, for callers
 * (the replay harness) whose verdicts arrive with the frame rather than by id. */
export type PoseLookup = (trackId: number, index: number) => TrackPoseVerdict | null;

export type PostureStabilizerState = Readonly<{
  tracker: PersonTrackerState;
  postures: ReadonlyMap<number, TemporalPostureState>;
}>;

export function createPostureStabilizerState(): PostureStabilizerState {
  return { tracker: createPersonTracker(), postures: new Map() };
}

const LABELS: Record<'standing' | 'sitting', string> = { standing: 'Đứng', sitting: 'Ngồi' };

function rawPosture(item: PostureDetection): 'standing' | 'sitting' | 'unknown' {
  if (item.posture) return item.posture;
  return item.classId === 1 ? 'standing' : 'sitting';
}

/**
 * Attach each posture detection to a short-lived per-frame track (the same
 * greedy-IoU tracker already used for the intrusion-zone feature) and run
 * its label through `lib/ai/temporal-state.ts`'s majority-vote smoothing.
 *
 * This directly fixes the root cause documented in
 * reports/behavior-accuracy-audit-20260904.md item #1: posture confirmation
 * was previously scene-global (one flicker anywhere in frame could not
 * corrupt another person's state only because there was no per-person
 * state at all — every detection independently re-derived its label every
 * frame with zero smoothing). This keeps `classifyPhoneUse()` and every
 * other caller's contract identical (same `Detection[]` shape, same
 * classId/label convention) — only the label is now temporally stabilized
 * per tracked person instead of per raw single-frame box.
 *
 * A track whose vote is still 'unknown' (not enough consistent votes yet,
 * or low per-frame confidence) keeps the single-frame heuristic's raw label
 * so a brand-new person is not reported as posture-less on their very first
 * frame — only flip-flopping across an *established* track is damped.
 */
export function stabilizePostureDetections<T extends PostureDetection>(
  previous: PostureStabilizerState,
  detections: readonly T[],
  now: number,
  /** Joint-based verdicts by track. When it has a fresh decided verdict for a
   * person, that verdict is this frame's raw claim instead of the box's (see
   * lib/ai/posture-fusion.ts); the vote below smooths both the same way. */
  poseFor?: PoseLookup,
): { state: PostureStabilizerState; people: T[] } {
  const boxes = detections.map((item) => ({
    x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2, score: item.score,
  }));
  const tracker = updatePersonTracker(previous.tracker, boxes, now);
  // Includes tracks the detector missed this frame but that are still inside
  // their TTL. Expiring against the visible set instead threw away the very
  // majority vote that exists to absorb a one-frame miss.
  const liveTrackIds = trackedIds(tracker);
  const postures = new Map(previous.postures);

  const people = detections.map((input, index) => {
    const trackId = tracker.tracks[index].trackId;
    const boxPosture = rawPosture(input);
    const fused = fusePosture(boxPosture, poseFor?.(trackId, index) ?? null, now, input);
    const raw = fused.posture;
    const item = { ...input, boxPosture, postureSource: fused.source };
    // Missing body evidence invalidates the old posture vote for this track.
    // Otherwise a confirmed sitting vote can overwrite a current unknown box.
    const priorState = raw === 'unknown'
      ? createPostureState(trackId)
      : postures.get(trackId) ?? createPostureState(trackId);
    const nextState = updatePostureState(priorState, {
      posture: raw as PostureState,
      confidence: item.score,
      observedAt: now,
    });
    postures.set(trackId, nextState);

    if (raw === 'unknown') {
      return { ...item, trackId, posture: 'unknown' as const, classId: 0, label: 'Chưa rõ tư thế' };
    }

    if (nextState.confirmed !== 'standing' && nextState.confirmed !== 'sitting') {
      return { ...item, trackId, posture: raw, classId: raw === 'standing' ? 1 : 0, label: LABELS[raw] };
    }
    if (nextState.confirmed === raw) {
      return { ...item, trackId, posture: raw, classId: raw === 'standing' ? 1 : 0, label: LABELS[raw] };
    }
    return {
      ...item,
      trackId,
      posture: nextState.confirmed,
      classId: nextState.confirmed === 'standing' ? 1 : 0,
      label: LABELS[nextState.confirmed],
      // The vote kept an earlier claim over this frame's. Name the source that
      // agrees with what is shown, not the one that was outvoted.
      postureSource: nextState.confirmed === boxPosture ? 'box' as const : 'pose' as const,
    };
  });

  // Drop temporal state only for tracks the tracker has already expired (past
  // TTL_MS with no detection), so a person who leaves and later re-enters
  // starts a fresh vote under their new trackId instead of an ever-growing Map.
  for (const trackId of postures.keys()) {
    if (!liveTrackIds.has(trackId)) postures.delete(trackId);
  }

  return { state: { tracker, postures }, people };
}

/** How much of a track's recent history agrees with its confirmed posture, in
 * [0,1], plus how many observations that is out of.
 *
 * This is the posture decision's own confidence. The person *detection* score
 * says how sure the detector is that a human is there, which is a different
 * quantity entirely — reporting it as posture confidence (what the UI and the
 * event payload used to do) overstates a bbox aspect-ratio heuristic as if a
 * classifier had produced it. */
export function postureAgreement(
  state: PostureStabilizerState,
  trackId: number,
): Readonly<{ posture: PostureState; agreement: number; observations: number }> {
  const entry = state.postures.get(trackId);
  if (!entry || entry.observations.length === 0) {
    return { posture: 'unknown', agreement: 0, observations: 0 };
  }
  const matching = entry.observations.filter((item) => item.posture === entry.confirmed).length;
  return {
    posture: entry.confirmed,
    agreement: matching / entry.observations.length,
    observations: entry.observations.length,
  };
}

/** Per-track posture diagnostics.
 *
 * "tư thế 0% nhất quán" is reported whenever a track has observations but its
 * confirmed posture is still `unknown`, because agreement is measured *against*
 * the confirmed value and nothing agrees with `unknown`. That single number
 * cannot distinguish the three things that produce it: a vote that has not
 * reached `REQUIRED_VOTES` yet, a vote that keeps being thrown away because the
 * track is new every frame, and a model whose output genuinely flip-flops.
 *
 * These are the counts that tell them apart, so the question is settled by
 * measurement rather than by tuning the threshold until the percentage looks
 * better.
 */
export type PostureTrackDiagnostics = Readonly<{
  trackId: number;
  /** How many observations are in the voting window right now. */
  observations: number;
  /** How many of them agree with `confirmed`. */
  matchingVotes: number;
  /** The most recent raw posture claim, before smoothing. */
  candidate: PostureState;
  confirmed: PostureState;
  lastObservedAt: number | null;
}>;

export function summarizePostureTracks(
  state: PostureStabilizerState,
): readonly PostureTrackDiagnostics[] {
  return [...state.postures.entries()].map(([trackId, entry]) => ({
    trackId,
    observations: entry.observations.length,
    matchingVotes: entry.observations.filter((item) => item.posture === entry.confirmed).length,
    candidate: entry.observations.at(-1)?.posture ?? 'unknown',
    confirmed: entry.confirmed,
    lastObservedAt: entry.lastObservedAt,
  }));
}

/** One line of the above, for the diagnostics readout the operator can see and
 * a browser session can scrape. Empty when nothing is being tracked. */
export function describePostureTracks(state: PostureStabilizerState): string {
  const tracks = summarizePostureTracks(state);
  if (!tracks.length) return 'chưa có track';
  return tracks
    .map((item) => `#${item.trackId} ${item.matchingVotes}/${item.observations}`
      + ` ${item.candidate}→${item.confirmed}`)
    .join(' · ');
}
