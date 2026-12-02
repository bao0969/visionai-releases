/// <reference lib="webworker" />

/**
 * Body re-identification (OSNet-AIN x1.0) in an ONNX Runtime realm of its own:
 * WebGPU when this worker can get an adapter, otherwise multi-threaded WASM.
 * A fault here cannot reach the page's detectors or the face worker.
 *
 * It names nobody. It returns one embedding per person crop; the page's
 * PersonIdentityTracker (lib/ai/person-identity.ts) decides who someone is.
 * No pixels leave this worker.
 */

import * as ort from 'onnxruntime-web/webgpu';
import { normalizeReid, reidTensor, REID_DIMENSIONS, REID_HEIGHT, REID_WIDTH } from '../lib/ai/reid-pipeline.ts';
import { fetchModelBytes } from './vision-base.ts';
import type { Rect } from './face-protocol.ts';
import { bodyTransfers, MIN_BODY_HEIGHT, MIN_BODY_WIDTH, type BodyResult, type ReidBackend, type ReidWorkerRequest, type ReidWorkerResponse } from './reid-protocol.ts';

type Session = Awaited<ReturnType<typeof ort.InferenceSession.create>>;

const scope = self as unknown as DedicatedWorkerGlobalScope;
const MAX_BATCH = 8;
const crop = new OffscreenCanvas(REID_WIDTH, REID_HEIGHT);
const cropContext = crop.getContext('2d', { willReadFrequently: true })!;
cropContext.imageSmoothingEnabled = true;
cropContext.imageSmoothingQuality = 'medium';
let session: Session | null = null;
let backend: ReidBackend = 'wasm';
let input = new Float32Array(MAX_BATCH * 3 * REID_WIDTH * REID_HEIGHT);

function post(message: ReidWorkerResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

function finite(values: ArrayLike<number>) {
  for (let i = 0; i < values.length; i += 1) if (!Number.isFinite(values[i])) return false;
  return true;
}

async function probe(candidate: Session) {
  const tensor = new ort.Tensor('float32', new Float32Array(3 * REID_WIDTH * REID_HEIGHT).fill(0.1), [1, 3, REID_HEIGHT, REID_WIDTH]);
  const out = await candidate.run({ [candidate.inputNames[0]]: tensor });
  const data = out[candidate.outputNames[0]].data as Float32Array;
  if (data.length !== REID_DIMENSIONS || !finite(data)) throw new Error('Model re-ID trả về kết quả không hợp lệ.');
}

async function init(request: Extract<ReidWorkerRequest, { type: 'init' }>) {
  ort.env.logLevel = 'error';
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  const { bytes } = await fetchModelBytes(request.model.url, request.model.sha256);
  const gpu = (navigator as Navigator & { gpu?: unknown }).gpu;
  if (gpu) {
    let candidate: Session | null = null;
    try {
      candidate = await ort.InferenceSession.create(bytes.slice(), { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      await probe(candidate);
      session = candidate;
      backend = 'webgpu';
    } catch {
      await candidate?.release().catch(() => undefined);
      session = null;
    }
  }
  if (!session) {
    session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    await probe(session);
    backend = 'wasm';
  }
  post({ type: 'ready', backend, modelBytes: bytes.length });
}

/** Embed every region (in bitmap pixels); a region too small to describe a person gives null. */
async function embedRegions(bitmap: ImageBitmap, regions: readonly Rect[]): Promise<(Float32Array | null)[]> {
  if (!session) throw new Error('Worker re-ID chưa sẵn sàng.');
  const results: (Float32Array | null)[] = regions.map(() => null);
  const usable = regions.flatMap((region, index) => region.width >= MIN_BODY_WIDTH && region.height >= MIN_BODY_HEIGHT ? [index] : []);
  for (let start = 0; start < usable.length; start += MAX_BATCH) {
    const batch = usable.slice(start, start + MAX_BATCH);
    const size = 3 * REID_WIDTH * REID_HEIGHT;
    if (input.length < batch.length * size) input = new Float32Array(batch.length * size);
    batch.forEach((index, slot) => {
      const r = regions[index];
      cropContext.drawImage(bitmap, r.x, r.y, r.width, r.height, 0, 0, REID_WIDTH, REID_HEIGHT);
      reidTensor(cropContext.getImageData(0, 0, REID_WIDTH, REID_HEIGHT), input, slot);
    });
    const tensor = new ort.Tensor('float32', input.subarray(0, batch.length * size), [batch.length, 3, REID_HEIGHT, REID_WIDTH]);
    const out = await session.run({ [session.inputNames[0]]: tensor });
    const data = out[session.outputNames[0]].data as Float32Array;
    batch.forEach((index, slot) => {
      results[index] = normalizeReid(data.subarray(slot * REID_DIMENSIONS, (slot + 1) * REID_DIMENSIONS));
    });
  }
  return results;
}

async function runFrame(request: Extract<ReidWorkerRequest, { type: 'frame' }>) {
  const { bitmap } = request;
  try {
    const started = performance.now();
    const embeddings = await embedRegions(bitmap, request.targets.map((target) => target.body));
    const bodies: BodyResult[] = request.targets.map((target, index) => ({ trackId: target.trackId, embedding: embeddings[index] }));
    post({ type: 'result', generation: request.generation, trackingEpoch: request.trackingEpoch, captureTime: request.captureTime,
      latencyMs: performance.now() - started, bodies }, bodyTransfers(bodies));
  } catch (reason) {
    post({ type: 'error', phase: 'frame', message: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    bitmap.close();
  }
}

async function embed(request: Extract<ReidWorkerRequest, { type: 'embed' }>) {
  const { bitmap } = request;
  try {
    const embeddings = await embedRegions(bitmap, request.regions);
    post({ type: 'embedded', requestId: request.requestId, embeddings }, bodyTransfers(embeddings.map((embedding) => ({ embedding }))));
  } catch (reason) {
    post({ type: 'error', phase: 'embed', requestId: request.requestId, message: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    bitmap.close();
  }
}

// One job at a time: a session is not re-entrant.
let queue: Promise<void> = Promise.resolve();
scope.addEventListener('message', (event: MessageEvent<ReidWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    void init(request).catch((reason) => post({ type: 'error', phase: 'init', message: reason instanceof Error ? reason.message : String(reason) }));
  } else if (request.type === 'frame') {
    queue = queue.then(() => runFrame(request));
  } else if (request.type === 'embed') {
    queue = queue.then(() => embed(request));
  } else if (request.type === 'stop') {
    void session?.release?.();
    session = null;
  }
});
