/// <reference lib="webworker" />

/**
 * The knife detector, in a runtime of its own.
 *
 * Measured on production (Intel gen-12lp): loading this model into the page's
 * WebGPU ORT runtime creates a session successfully and then corrupts the shared
 * WebAssembly heap on its first run — `getBindGroupLayout` on undefined,
 * `memory access out of bounds` 0.1s later, and every healthy detector dead by
 * t=40 because the heap belongs to the page. The same model on the WASM provider
 * is fine: 38ms to create, ~500-600ms per run, output `[1,5,5376]`.
 *
 * A dedicated worker is a separate JavaScript realm with its own WebAssembly
 * memory, so a fault in here cannot reach the WebGPU runtime running person,
 * phone and posture on the main thread. That isolation is the whole point of
 * this file, which is why it imports the *wasm* build and never the webgpu one,
 * and never touches `ort.env` on the page.
 *
 * It deliberately does not decode. It returns the raw output tensor and the
 * letterbox geometry, and `decodeDetections()` on the main thread — the same
 * function the production models go through — turns that into boxes. A second
 * decoder here would drift from the first one the day either is touched.
 */

import {
  LETTERBOX_FILL,
  letterboxGeometry,
  pixelsToTensor,
} from './vision-base';
import type {
  KnifeRegionOutput,
  KnifeWorkerRequest,
  KnifeWorkerResponse,
} from './knife-protocol';
import { knifeWorkerThreads } from './knife-worker-policy';

type OrtWasm = typeof import('onnxruntime-web/wasm');
type WasmSession = Awaited<ReturnType<OrtWasm['InferenceSession']['create']>>;

const scope = self as unknown as DedicatedWorkerGlobalScope;

let session: WasmSession | null = null;
let ort: OrtWasm | null = null;
let inputSize = 0;
let canvas: OffscreenCanvas | null = null;
let context: OffscreenCanvasRenderingContext2D | null = null;
// Regions run one after another and the WASM session copies its input into
// its own heap, so one tensor buffer serves every run.
let inputBuffer: Float32Array | undefined;

function post(message: KnifeWorkerResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

/** The manifest's hash is the only thing that says the bytes are the model the
 * rest of the system believes is loaded. A mismatch fails the load: serving a
 * different artefact under the same version would make every measurement taken
 * afterwards describe a model nobody can identify. */
async function verifiedModelBytes(url: string, expectedSha256: string): Promise<Uint8Array> {
  const response = await fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Không tải được model dao (HTTP ${response.status}).`);
  const buffer = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const actual = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (actual !== expectedSha256) {
    throw new Error('Model dao không khớp SHA-256 trong manifest. Từ chối dùng.');
  }
  return new Uint8Array(buffer);
}

async function init(request: Extract<KnifeWorkerRequest, { type: 'init' }>) {
  // The wasm-only build. Importing the webgpu entry here would defeat the
  // isolation this worker exists for, even if WebGPU were never selected.
  ort = await import('onnxruntime-web/wasm');
  ort.env.logLevel = 'warning';
  // No proxy: this worker is already off the main thread, so the proxy worker
  // ORT can spawn buys nothing here and adds a second runtime to reason about.
  ort.env.wasm.numThreads = knifeWorkerThreads(scope.crossOriginIsolated, navigator.hardwareConcurrency);
  ort.env.wasm.proxy = false;

  const bytes = await verifiedModelBytes(request.modelUrl, request.sha256);
  session = await ort.InferenceSession.create(bytes, {
    graphOptimizationLevel: 'all',
    executionProviders: ['wasm'],
  });
  inputSize = request.inputSize;
  canvas = new OffscreenCanvas(inputSize, inputSize);
  context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Worker dao không tạo được OffscreenCanvas 2D.');

  post({ type: 'ready', backend: 'wasm', modelBytes: bytes.length });
}

async function runFrame(request: Extract<KnifeWorkerRequest, { type: 'frame' }>) {
  const bitmap = request.bitmap;
  try {
    if (!session || !ort || !context) throw new Error('Worker dao chưa sẵn sàng.');
    const startedAt = performance.now();
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    const outputs: KnifeRegionOutput[] = [];
    // One run per region, in order. A region is letterboxed exactly as a whole
    // frame would be, so decodeDetections() maps its boxes back into region
    // pixels and the page adds the region's offset.
    for (const region of request.regions) {
      const { scale, drawWidth, drawHeight, padX, padY } =
        letterboxGeometry(inputSize, region.width, region.height);
      context.fillStyle = LETTERBOX_FILL;
      context.fillRect(0, 0, inputSize, inputSize);
      context.drawImage(
        bitmap, region.x, region.y, region.width, region.height,
        padX, padY, drawWidth, drawHeight,
      );
      const input = pixelsToTensor(context.getImageData(0, 0, inputSize, inputSize).data, inputSize, inputBuffer);
      inputBuffer = input;
      const output = await session.run({
        [inputName]: new ort.Tensor('float32', input, [1, 3, inputSize, inputSize]),
      });
      const tensor = output[outputName];
      // Copied out of ORT's own buffer before transfer: the session reuses its
      // output allocation, and handing that away would detach memory the runtime
      // still owns — the failure mode that corrupted the main runtime once already.
      outputs.push({
        region,
        data: new Float32Array(tensor.data as Float32Array),
        dims: tensor.dims.map(Number),
        scale,
        padX,
        padY,
      });
    }

    post({
      type: 'result',
      generation: request.generation,
      frameId: request.frameId,
      mediaTime: request.mediaTime,
      captureTime: request.captureTime,
      latencyMs: performance.now() - startedAt,
      outputs,
      sourceWidth: request.sourceWidth,
      sourceHeight: request.sourceHeight,
      frameWidth: request.frameWidth,
      frameHeight: request.frameHeight,
    }, outputs.map((item) => item.data.buffer));
  } catch (reason) {
    post({
      type: 'error',
      phase: 'frame',
      generation: request.generation,
      frameId: request.frameId,
      message: reason instanceof Error ? reason.message : String(reason),
    });
  } finally {
    // Always, on every path: an ImageBitmap holds decoded pixels until it is
    // closed, and one leaked per frame at 1-2 frames a second is a leak that
    // would be blamed on the model.
    bitmap.close();
  }
}

scope.addEventListener('message', (event: MessageEvent<KnifeWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    void init(request).catch((reason) => {
      post({
        type: 'error',
        phase: 'init',
        message: reason instanceof Error ? reason.message : String(reason),
      });
    });
    return;
  }
  if (request.type === 'frame') {
    void runFrame(request);
    return;
  }
  if (request.type === 'stop') {
    const closing = session;
    session = null;
    void closing?.release?.();
    canvas = null;
    context = null;
  }
});
