/**
 * The contract between the page and the pose worker.
 *
 * The page sends one frame and the crop of each person it wants measured; the
 * worker answers with landmarks in frame pixels, one slot per crop, in the same
 * order. It does not classify. `classifyPosePosture()` runs on the page against
 * the heuristic labels of that same frame, so the comparison is between two
 * answers about identical pixels.
 */

export const POSE_LANDMARK_COUNT = 33;
/** x, y (frame pixels) and visibility, per landmark. */
export const POSE_LANDMARK_STRIDE = 3;

export type PoseCrop = Readonly<{ x: number; y: number; width: number; height: number }>;

export type PoseWorkerRequest =
  | Readonly<{
    type: 'init';
    modelUrl: string;
    /** The worker refuses model bytes that do not match. */
    sha256: string;
    loaderUrl: string;
    wasmUrl: string;
  }>
  | Readonly<{
    type: 'frame';
    generation: number;
    frameId: number;
    captureTime: number;
    /** Transferred, not copied. The worker closes it. */
    bitmap: ImageBitmap;
    crops: readonly PoseCrop[];
  }>
  | Readonly<{ type: 'stop' }>;

export type PoseWorkerResponse =
  | Readonly<{ type: 'ready'; backend: 'cpu'; modelBytes: number }>
  | Readonly<{
    type: 'result';
    generation: number;
    frameId: number;
    captureTime: number;
    latencyMs: number;
    /** crops.length × POSE_LANDMARK_COUNT × POSE_LANDMARK_STRIDE. */
    landmarks: Float32Array;
    /** 1 where a pose was found in that crop, 0 where none was. */
    found: Uint8Array;
  }>
  | Readonly<{
    type: 'error';
    phase: 'init' | 'frame';
    generation?: number;
    frameId?: number;
    message: string;
  }>;
