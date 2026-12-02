export type PersonBox = Readonly<{ x1: number; y1: number; x2: number; y2: number; score: number }>;
export type PersonTrack = PersonBox & Readonly<{
  trackId: number;
  /** Last time a detection was matched to this track. */
  lastSeenAt: number;
  firstSeenAt: number;
  /** Number of frames this track has been matched to a detection. */
  observations: number;
  /** Constant-velocity Kalman state of the box (lib/ai/byte-tracker.ts). */
  motion?: BoxMotion;
}>;

/** Per-coordinate [position, velocity, P00, P01, P11] for centre x, centre y, width, height. */
export type BoxMotion = Readonly<{ cx: readonly number[]; cy: readonly number[]; w: readonly number[]; h: readonly number[]; at: number }>;

export type PersonTrackerState = Readonly<{
  /** Tracks matched to a detection in the most recent update, in the same order
   * as the detections that were passed in, so callers can index-align their own
   * per-detection data (see lib/ai/posture-stabilizer.ts). This is the count of
   * people actually visible right now — a lost track is never in here. */
  tracks: readonly PersonTrack[];
  /** Tracks still inside TRACK_TTL_MS that no detection matched in the most
   * recent update. They keep their identity so a detector miss shorter than the
   * TTL does not renumber a person, but they are deliberately not reported as
   * visible people. */
  lost: readonly PersonTrack[];
  nextTrackId: number;
  lastUpdatedAt: number | null;
}>;

export const TRACK_TTL_MS = 2_000;
const MIN_IOU = 0.25;
/** Monotonic clocks still jitter by a fraction of a millisecond between reads,
 * and a frame's capture time can legitimately be read slightly out of order.
 * Tolerate that, but treat a larger jump backwards as a new time base (camera
 * restart, source switch) and refuse to carry identities across it — a stale
 * `lastSeenAt` on the old clock would otherwise keep tracks alive forever. */
const BACKWARD_TOLERANCE_MS = 250;

export function createPersonTracker(): PersonTrackerState {
  return { tracks: [], lost: [], nextTrackId: 1, lastUpdatedAt: null };
}

/** Every track that still holds an identity, visible or not. Callers keeping
 * per-track state (posture votes, hold timers) must expire against this, not
 * against `tracks`, or a single missed detection throws the state away. */
export function trackedIds(state: PersonTrackerState): Set<number> {
  return new Set([...state.tracks, ...state.lost].map((track) => track.trackId));
}

function iou(a: PersonBox, b: PersonBox) {
  const area = (box: PersonBox) => Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
  const intersection = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
    * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return intersection / Math.max(1e-6, area(a) + area(b) - intersection);
}

/** The tracker used until 2026-12-02, kept as the baseline of the MOT17
 * comparison in reports/person-reid-20261130.md. Not ByteTrack.
 *
 * Association is global-greedy on IoU (best overlapping pair first), the same
 * shape already used by `updateIntrusionTracks` in app/spatial-events.ts, so
 * the result does not depend on the order detections arrive in or on their
 * score ranking. */
export function updateGreedyPersonTracker(
  previous: PersonTrackerState,
  detections: readonly PersonBox[],
  observedAt: number,
  trackTtlMs = TRACK_TTL_MS,
): PersonTrackerState {
  const regression = previous.lastUpdatedAt === null ? 0 : previous.lastUpdatedAt - observedAt;
  const clockReset = regression > BACKWARD_TOLERANCE_MS;
  // Small regressions are jitter: keep the tracks but never let a track's
  // lastSeenAt move backwards, so TTL arithmetic stays monotonic.
  const now = clockReset ? observedAt : Math.max(observedAt, previous.lastUpdatedAt ?? observedAt);
  const candidates = clockReset
    ? []
    : [...previous.tracks, ...previous.lost].filter((track) => now - track.lastSeenAt <= trackTtlMs);

  const pairs: Array<{ candidateIndex: number; detectionIndex: number; overlap: number }> = [];
  candidates.forEach((track, candidateIndex) => {
    detections.forEach((detection, detectionIndex) => {
      const overlap = iou(track, detection);
      if (overlap >= MIN_IOU) pairs.push({ candidateIndex, detectionIndex, overlap });
    });
  });
  // Ties broken by the more recently seen track, then by the lower id, so the
  // outcome is fully determined by the input and not by array order.
  pairs.sort((left, right) => right.overlap - left.overlap
    || candidates[right.candidateIndex].lastSeenAt - candidates[left.candidateIndex].lastSeenAt
    || candidates[left.candidateIndex].trackId - candidates[right.candidateIndex].trackId);

  const matchedCandidates = new Map<number, number>();
  const matchedDetections = new Map<number, number>();
  for (const pair of pairs) {
    if (matchedCandidates.has(pair.candidateIndex) || matchedDetections.has(pair.detectionIndex)) continue;
    matchedCandidates.set(pair.candidateIndex, pair.detectionIndex);
    matchedDetections.set(pair.detectionIndex, pair.candidateIndex);
  }

  let nextTrackId = previous.nextTrackId;
  const tracks = detections.map((detection, detectionIndex) => {
    const candidateIndex = matchedDetections.get(detectionIndex);
    const matched = candidateIndex === undefined ? undefined : candidates[candidateIndex];
    return {
      ...detection,
      trackId: matched?.trackId ?? nextTrackId++,
      firstSeenAt: matched?.firstSeenAt ?? now,
      lastSeenAt: now,
      observations: (matched?.observations ?? 0) + 1,
    };
  });

  const lost = candidates.filter((_track, candidateIndex) => !matchedCandidates.has(candidateIndex));
  return { tracks, lost, nextTrackId, lastUpdatedAt: now };
}

export { updateByteTracker as updatePersonTracker } from './byte-tracker.ts';
