import type { FaceBox } from './face-geometry.ts';

export type FaceScan = Readonly<{
  faceCount: number;
  /** Boxes normalized to the full video frame. Poor crops can still show a face box. */
  faces: readonly Readonly<{ box: FaceBox; vector: readonly number[] | null }>[];
}>;

export type FaceWorkerRequest = { type: 'init' } | { type: 'frame'; id: number; bitmap: ImageBitmap };
export type FaceWorkerResponse =
  | { type: 'ready' }
  | { type: 'result'; id: number; scan: FaceScan }
  | { type: 'error' };
