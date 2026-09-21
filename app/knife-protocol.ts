/**
 * The contract between the page and the knife worker.
 *
 * Every frame carries the identity of the moment it was captured, and every
 * result carries the same identity back. That is what lets the page throw away
 * an answer about a frame the camera has long since moved past: a knife box
 * from ten seconds ago attached to the person standing there now would be a
 * fabricated observation, and the alert built on it would be indistinguishable
 * from a real one.
 */

export type KnifeWorkerRequest =
  | Readonly<{
    type: 'init';
    modelUrl: string;
    /** From the manifest. The worker refuses bytes that do not match. */
    sha256: string;
    inputSize: number;
  }>
  | Readonly<{
    type: 'frame';
    /** The run this frame belongs to. Bumped by every stop/start. */
    generation: number;
    /** The frame clock's id for these pixels. */
    frameId: number;
    mediaTime: number;
    captureTime: number;
    sourceWidth: number;
    sourceHeight: number;
    /** Transferred, not copied. The worker closes it. */
    bitmap: ImageBitmap;
  }>
  | Readonly<{ type: 'stop' }>;

export type KnifeWorkerResponse =
  | Readonly<{ type: 'ready'; backend: 'wasm'; modelBytes: number }>
  | Readonly<{
    type: 'result';
    generation: number;
    frameId: number;
    mediaTime: number;
    captureTime: number;
    latencyMs: number;
    /** The model's raw output. Decoded on the page by decodeDetections(), the
     * same function the WebGPU models go through, so there is exactly one
     * decoder in the system. */
    data: Float32Array;
    dims: readonly number[];
    scale: number;
    padX: number;
    padY: number;
    sourceWidth: number;
    sourceHeight: number;
  }>
  | Readonly<{
    type: 'error';
    phase: 'init' | 'frame';
    generation?: number;
    frameId?: number;
    message: string;
  }>;
