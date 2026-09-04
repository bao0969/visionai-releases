import type { PersonTrackerState } from './person-tracker.ts';
import { createPersonTracker, updatePersonTracker } from './person-tracker.ts';
import type { PostureState, TemporalPostureState } from './temporal-state.ts';
import { createPostureState, updatePostureState } from './temporal-state.ts';

/** Minimal shape this module needs from app/vision.ts's `Detection`, kept
 * decoupled so lib/ai does not import from app/. `classId` follows the same
 * convention as `inferCoarsePosture()`: 0 = sitting ("Ngồi"), 1 = standing
 * ("Đứng"). */
export type PostureDetection = Readonly<{
  x1: number; y1: number; x2: number; y2: number; score: number;
  classId: number; label: string; trackId?: number;
}>;

export type PostureStabilizerState = Readonly<{
  tracker: PersonTrackerState;
  postures: ReadonlyMap<number, TemporalPostureState>;
}>;

export function createPostureStabilizerState(): PostureStabilizerState {
  return { tracker: createPersonTracker(), postures: new Map() };
}

const LABELS: Record<'standing' | 'sitting', string> = { standing: 'Đứng', sitting: 'Ngồi' };

function rawPosture(classId: number): 'standing' | 'sitting' {
  return classId === 1 ? 'standing' : 'sitting';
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
): { state: PostureStabilizerState; people: T[] } {
  const boxes = detections.map((item) => ({
    x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2, score: item.score,
  }));
  const tracker = updatePersonTracker(previous.tracker, boxes, now);
  const activeTrackIds = new Set(tracker.tracks.map((track) => track.trackId));
  const postures = new Map(previous.postures);

  const people = detections.map((item, index) => {
    const trackId = tracker.tracks[index].trackId;
    const raw = rawPosture(item.classId);
    const priorState = postures.get(trackId) ?? createPostureState(trackId);
    const nextState = updatePostureState(priorState, {
      posture: raw as PostureState,
      confidence: item.score,
      observedAt: now,
    });
    postures.set(trackId, nextState);

    if (nextState.confirmed !== 'standing' && nextState.confirmed !== 'sitting') {
      return { ...item, trackId };
    }
    if (nextState.confirmed === raw) return { ...item, trackId };
    return {
      ...item,
      trackId,
      classId: nextState.confirmed === 'standing' ? 1 : 0,
      label: LABELS[nextState.confirmed],
    };
  });

  // Drop temporal state for tracks the tracker has already expired (TTL'd
  // out), so a person who leaves and later re-enters starts a fresh vote
  // under their new trackId instead of an ever-growing Map.
  for (const trackId of postures.keys()) {
    if (!activeTrackIds.has(trackId)) postures.delete(trackId);
  }

  return { state: { tracker, postures }, people };
}
