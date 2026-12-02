/**
 * Contract between the page and the body re-identification worker
 * (app/reid-worker.ts). Like the face worker, results carry the camera
 * generation, tracking epoch and capture time of their frame, so an embedding
 * of whoever stood there before a camera switch is never attached to a new track.
 */

import type { Rect } from './face-protocol.ts';

/** One tracked person's whole box, in bitmap pixels. */
export type BodyTarget = Readonly<{ trackId: number; body: Rect }>;

export type BodyResult = Readonly<{
  trackId: number;
  /** L2-normalised 512-d OSNet embedding, or null when the crop was too small. */
  embedding: Float32Array | null;
}>;

export type ReidBackend = 'webgpu' | 'wasm';

export type ReidWorkerRequest =
  | Readonly<{ type: 'init'; model: Readonly<{ url: string; sha256: string }> }>
  | Readonly<{ type: 'frame'; generation: number; trackingEpoch: number; captureTime: number; targets: readonly BodyTarget[]; bitmap: ImageBitmap }>
  | Readonly<{ type: 'embed'; requestId: number; bitmap: ImageBitmap; regions: readonly Rect[] }>
  | Readonly<{ type: 'stop' }>;

export type ReidWorkerResponse =
  | Readonly<{ type: 'ready'; backend: ReidBackend; modelBytes: number }>
  | Readonly<{ type: 'result'; generation: number; trackingEpoch: number; captureTime: number; latencyMs: number; bodies: readonly BodyResult[] }>
  | Readonly<{ type: 'embedded'; requestId: number; embeddings: readonly (Float32Array | null)[] }>
  | Readonly<{ type: 'error'; phase: 'init' | 'frame' | 'embed'; message: string; requestId?: number }>;

/** Smallest person box, in source pixels, worth a body embedding. */
export const MIN_BODY_WIDTH = 24;
export const MIN_BODY_HEIGHT = 64;

export function bodyTransfers(bodies: readonly { embedding: Float32Array | null }[]): Transferable[] {
  return bodies.flatMap(({ embedding }) => embedding ? [embedding.buffer] : []);
}
