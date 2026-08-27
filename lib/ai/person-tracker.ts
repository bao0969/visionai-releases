export type PersonBox = Readonly<{ x1: number; y1: number; x2: number; y2: number; score: number }>;
export type PersonTrack = PersonBox & Readonly<{ trackId: number; lastSeenAt: number }>;
export type PersonTrackerState = Readonly<{ tracks: readonly PersonTrack[]; nextTrackId: number }>;

const TRACK_TTL_MS = 2_000;
const MIN_IOU = 0.25;

export function createPersonTracker(): PersonTrackerState { return { tracks: [], nextTrackId: 1 }; }

function iou(a: PersonBox, b: PersonBox) {
  const area = (box: PersonBox) => Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
  const intersection = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
    * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return intersection / Math.max(1e-6, area(a) + area(b) - intersection);
}

/** Lightweight baseline tracker for shadow behavior experiments; not ByteTrack. */
export function updatePersonTracker(
  previous: PersonTrackerState,
  detections: readonly PersonBox[],
  observedAt: number,
): PersonTrackerState {
  const available = previous.tracks.filter((track) => observedAt - track.lastSeenAt <= TRACK_TTL_MS);
  const used = new Set<number>();
  let nextTrackId = previous.nextTrackId;
  const tracks = detections.map((detection) => {
    const candidate = available
      .filter((track) => !used.has(track.trackId))
      .map((track) => ({ track, overlap: iou(track, detection) }))
      .filter(({ overlap }) => overlap >= MIN_IOU)
      .sort((a, b) => b.overlap - a.overlap)[0]?.track;
    const trackId = candidate?.trackId ?? nextTrackId++;
    used.add(trackId);
    return { ...detection, trackId, lastSeenAt: observedAt };
  });
  return { tracks, nextTrackId };
}
