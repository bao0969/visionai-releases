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

import type { ScanRegion } from './knife-regions';

/** Explicit local private-WebGPU experiment. Omitting the auxiliary runs only
 * the primary model; the shipped manifest never enables either mode. */
export type KnifeEnsembleExperiment = Readonly<{
  adapterVendor: 'amd';
  auxiliary?: Readonly<{ url: string; sha256: string; inputSize: number }>;
}>;

/** One model run of a scan: the region it looked at (in bitmap pixels), its raw
 * output, and the letterbox geometry needed to decode it. */
export type KnifeRegionOutput = Readonly<{
  region: ScanRegion;
  data: Float32Array;
  dims: readonly number[];
  scale: number;
  padX: number;
  padY: number;
}>;

export type KnifeWorkerRequest =
  | Readonly<{
    type: 'init';
    modelUrl: string;
    /** From the manifest. The worker refuses bytes that do not match. */
    sha256: string;
    inputSize: number;
    ensemble?: KnifeEnsembleExperiment;
  }>
  | Readonly<{
    type: 'frame';
    /** The run this frame belongs to. Bumped by every stop/start. */
    generation: number;
    /** The frame clock's id for these pixels. */
    frameId: number;
    mediaTime: number;
    captureTime: number;
    /** The bitmap's size. */
    sourceWidth: number;
    sourceHeight: number;
    /** The dashboard frame's size; detections are reported in these pixels. */
    frameWidth: number;
    frameHeight: number;
    /** What to score, in bitmap pixels; see app/knife-regions.ts. One model
     * run per region. */
    regions: readonly ScanRegion[];
    /** Transferred, not copied. The worker closes it. */
    bitmap: ImageBitmap;
  }>
  | Readonly<{ type: 'stop' }>;

export type KnifeWorkerResponse =
  | Readonly<{ type: 'ready'; backend: 'wasm' | 'webgpu'; modelBytes: number }>
  | Readonly<{
    type: 'result';
    generation: number;
    frameId: number;
    mediaTime: number;
    captureTime: number;
    /** Whole scan, every region. */
    latencyMs: number;
    /** Spatial regions scanned. Omitted by the single-model worker, where
     * outputs.length is also the region count. Multiple model outputs for the
     * same crop must count as one region's combined cost. */
    regionCount?: number;
    /** The model's raw output per region. Decoded on the page by
     * decodeDetections(), the same function the WebGPU models go through, so
     * there is exactly one decoder in the system. */
    outputs: readonly KnifeRegionOutput[];
    sourceWidth: number;
    sourceHeight: number;
    frameWidth: number;
    frameHeight: number;
  }>
  | Readonly<{
    type: 'error';
    phase: 'init' | 'frame';
    generation?: number;
    frameId?: number;
    message: string;
  }>;
