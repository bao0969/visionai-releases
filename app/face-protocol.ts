/**
 * Contract between the page and the face worker (app/face-worker.ts).
 *
 * Results carry the generation and capture time of the frame they describe, so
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
  faceScore: number | null;
  /** Clothing histograms (lib/ai/appearance.ts), or null when the body was too small. */
  upper: Float32Array | null;
  lower: Float32Array | null;
}>;

export type FaceWorkerRequest =
  | Readonly<{ type: 'init'; detector: Readonly<{ url: string; sha256: string }>; embedder: Readonly<{ url: string; sha256: string }> }>
  | Readonly<{ type: 'frame'; generation: number; captureTime: number; targets: readonly FaceTarget[]; bitmap: ImageBitmap }>
  | Readonly<{ type: 'enroll'; requestId: number; bitmap: ImageBitmap }>
  | Readonly<{ type: 'stop' }>;

export type FaceWorkerResponse =
  | Readonly<{ type: 'ready'; modelBytes: number }>
  | Readonly<{ type: 'result'; generation: number; captureTime: number; latencyMs: number; tracks: readonly FaceTrackResult[] }>
  | Readonly<{ type: 'enrolled'; requestId: number; embedding: Float32Array | null; faces: number; reason: string | null }>
  | Readonly<{ type: 'error'; phase: 'init' | 'frame' | 'enroll'; message: string; requestId?: number; generation?: number }>;

/** Each buffer once: a signature whose legs were hidden reuses the torso
 * histogram for `lower`, and listing the same ArrayBuffer twice makes
 * postMessage throw (DataCloneError), which dropped the whole result. */
export function uniqueTransferables(arrays: readonly (ArrayBufferView | null | undefined)[]): Transferable[] {
  const buffers = new Set<Transferable>();
  for (const array of arrays) if (array) buffers.add(array.buffer as ArrayBuffer);
  return [...buffers];
}
