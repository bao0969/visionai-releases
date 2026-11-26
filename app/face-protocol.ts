/**
 * Contract between the page and the face worker (app/face-worker.ts).
 *
 * Results carry the camera generation, tracking epoch and capture time of the frame they describe, so
 * a name from a previous camera run can never be attached to whoever is
 * standing there now.
 */

export type Rect = Readonly<{ x: number; y: number; width: number; height: number }>;

/** One tracked person to look at, in bitmap pixels. */
export type FaceTarget = Readonly<{
  trackId: number;
  /** Where the head should be: the top of the person box, padded. */
  head: Rect;
  /** The whole person box, for the clothing signature. */
  body: Rect;
  /** Recent MediaPipe skeleton in bitmap pixels [x, y, visibility], or null. */
  skeleton: readonly (readonly [number, number, number])[] | null;
}>;

export type FaceTrackResult = Readonly<{
  trackId: number;
  /** L2-normalised SFace embedding of a usable face, or null when no usable face was seen. */
  embedding: Float32Array | null;
  /** More than one face is plausible in the crop. No face or outfit is attributed. */
  ambiguous?: boolean;
  /** Where the usable face was found in the original frame. */
  faceRect?: Rect;
  faceScore: number | null;
  /** Clothing histograms (lib/ai/appearance.ts), or null when the body was too small. */
  upper: Float32Array | null;
  lower: Float32Array | null;
}>;

/** One physical face can be returned by more than one overlapping person crop. */
export function overlappingFaceTracks(tracks: readonly FaceTrackResult[]): Set<number> {
  const ambiguous = new Set<number>();
  for (const [index, first] of tracks.entries()) {
    const a = first.faceRect;
    if (!a) continue;
    for (const second of tracks.slice(index + 1)) {
      const b = second.faceRect;
      if (!b) continue;
      const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
      const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      if (width * height > 0.6 * Math.min(a.width * a.height, b.width * b.height)) {
        ambiguous.add(first.trackId);
        ambiguous.add(second.trackId);
      }
    }
  }
  return ambiguous;
}

/** A frame can reuse the torso histogram as its lower-body histogram. */
export function faceTrackTransfers(tracks: readonly FaceTrackResult[]): Transferable[] {
  const buffers = new Set<Transferable>();
  for (const { embedding, upper, lower } of tracks) {
    for (const values of [embedding, upper, lower]) {
      if (values) buffers.add(values.buffer);
    }
  }
  return [...buffers];
}

export type FaceWorkerRequest =
  | Readonly<{ type: 'init'; detector: Readonly<{ url: string; sha256: string }>; embedder: Readonly<{ url: string; sha256: string }> }>
  | Readonly<{ type: 'frame'; generation: number; trackingEpoch: number; captureTime: number; targets: readonly FaceTarget[]; bitmap: ImageBitmap }>
  | Readonly<{ type: 'enroll'; requestId: number; bitmap: ImageBitmap }>
  | Readonly<{ type: 'stop' }>;

export type FaceWorkerResponse =
  | Readonly<{ type: 'ready'; modelBytes: number }>
  | Readonly<{ type: 'result'; generation: number; trackingEpoch: number; captureTime: number; latencyMs: number; tracks: readonly FaceTrackResult[] }>
  | Readonly<{ type: 'enrolled'; requestId: number; embedding: Float32Array | null; faces: number; reason: string | null }>
  | Readonly<{ type: 'error'; phase: 'init' | 'frame' | 'enroll'; message: string; requestId?: number; generation?: number }>;
