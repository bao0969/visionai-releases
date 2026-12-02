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
  /** L2-normalised AdaFace embedding (512-d) of a usable face, or null when no usable face was seen. */
  embedding: Float32Array | null;
  /** More than one face is plausible in the crop. No face or outfit is attributed. */
  ambiguous?: boolean;
  /** Where the usable face was found in the original frame. */
  faceRect?: Rect;
  /** Every face of a crop that held more than one (frame pixels), so a face that
   * another crop also returned can be recognised as shared. */
  seenFaces?: readonly Rect[];
  faceScore: number | null;
  /** AdaFace feature norm: higher for sharper, more frontal faces. */
  faceQuality?: number | null;
  /** Clothing histograms (lib/ai/appearance.ts), or null when the body was too small. */
  upper: Float32Array | null;
  lower: Float32Array | null;
}>;

function sameFace(a: Rect, b: Rect): boolean {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height > 0.6 * Math.min(a.width * a.height, b.width * b.height);
}

/** One physical face can be returned by more than one overlapping person crop,
 * including a crop that held several faces and so named nobody. */
export function overlappingFaceTracks(tracks: readonly FaceTrackResult[]): Set<number> {
  const ambiguous = new Set<number>();
  for (const [index, first] of tracks.entries()) {
    const a = first.faceRect;
    if (!a) continue;
    for (const [other, second] of tracks.entries()) {
      if (other === index) continue;
      const b = second.faceRect;
      if ((other > index && b && sameFace(a, b)) || second.seenFaces?.some((face) => sameFace(a, face))) {
        ambiguous.add(first.trackId);
        ambiguous.add(second.trackId);
      }
    }
  }
  return ambiguous;
}

/** Whether a face found in a person's head crop is too far from that person's
 * body to be theirs. Upright: the centre must lie in the top 65% of the body box.
 * Lying (box wider than tall, e.g. after a fall): anywhere in the box. */
export function faceOutsideBody(face: Rect, body: Rect): boolean {
  const cx = face.x + face.width / 2, cy = face.y + face.height / 2;
  const reach = body.width > body.height ? 1 : 0.65;
  return cx < body.x || cx > body.x + body.width || cy < body.y || cy > body.y + body.height * reach;
}

/** Count both comparable detections and faces large enough to be recognised
 * on their own, even if the main person is much closer to the camera. */
export function competingFaces<T extends { width: number }>(faces: readonly T[], minUsableWidth: number): T[] {
  const largest = Math.max(0, ...faces.map((face) => face.width));
  const minimum = Math.min(largest * 0.5, minUsableWidth);
  return faces.filter((face) => face.width >= minimum);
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
  | Readonly<{ type: 'init'; detector: Readonly<{ url: string; sha256: string }>;
      embedder: Readonly<{ url: string; sha256: string; externalData: readonly Readonly<{ path: string; url: string; sha256: string }>[] }> }>
  | Readonly<{ type: 'frame'; generation: number; trackingEpoch: number; captureTime: number; targets: readonly FaceTarget[]; bitmap: ImageBitmap }>
  | Readonly<{ type: 'enroll'; requestId: number; bitmap: ImageBitmap }>
  | Readonly<{ type: 'stop' }>;

export type FaceWorkerResponse =
  | Readonly<{ type: 'ready'; modelBytes: number; backend?: 'webgpu' | 'wasm' }>
  | Readonly<{ type: 'result'; generation: number; trackingEpoch: number; captureTime: number; latencyMs: number; tracks: readonly FaceTrackResult[] }>
  | Readonly<{ type: 'enrolled'; requestId: number; embedding: Float32Array | null; quality?: number; faces: number; reason: string | null }>
  | Readonly<{ type: 'error'; phase: 'init' | 'frame' | 'enroll'; message: string; requestId?: number; generation?: number }>;
