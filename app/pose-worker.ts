/// <reference lib="webworker" />

/**
 * MediaPipe pose, in a runtime of its own, on the CPU.
 *
 * Same reasoning as app/knife-worker.ts: adding a second model to the page's
 * WebGPU runtime once corrupted the shared heap and took every detector down.
 * A dedicated worker is a separate realm with separate WebAssembly memory, and
 * the CPU delegate keeps this off the GPU the alerting detectors depend on.
 *
 * It returns landmarks only. Classification happens on the page, next to the
 * heuristic labels of the same frame.
 */

import { PoseLandmarker } from '@mediapipe/tasks-vision';
import {
  POSE_LANDMARK_COUNT,
  POSE_LANDMARK_STRIDE,
  type PoseWorkerRequest,
  type PoseWorkerResponse,
} from './pose-protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope & {
  ModuleFactory?: unknown;
};

let landmarker: PoseLandmarker | null = null;
let moduleFactory: unknown = null;

/**
 * Load MediaPipe's runtime ourselves, with the browser's own `import()`.
 *
 * Left to itself MediaPipe calls importScripts() and only falls back to
 * import() on a TypeError, which assumes it knows what kind of worker it is in.
 * It does not: Turbopack (what Vercel runs) boots even a `type: 'module'`
 * worker as a classic one, so importScripts succeeded, ran the module-format
 * loader as a classic script and failed on production with "Cannot use
 * 'import.meta' outside a module". Vite gives a real module worker instead.
 * Native import() works in both — verified in a classic worker under the
 * production CSP — so the loader is imported here and MediaPipe is handed an
 * empty loader path, which it treats as "already loaded".
 *
 * The factory is kept because MediaPipe clears the global after using it, and
 * a module is only evaluated once per realm.
 */
async function ensureModuleFactory(loaderUrl: string) {
  if (!moduleFactory) {
    await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ loaderUrl);
    moduleFactory = scope.ModuleFactory;
    if (typeof moduleFactory !== 'function') throw new Error('Runtime MediaPipe không khởi tạo được ModuleFactory.');
  }
  scope.ModuleFactory = moduleFactory;
}

function post(message: PoseWorkerResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

async function verifiedModelBytes(url: string, expectedSha256: string): Promise<Uint8Array> {
  const response = await fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Không tải được model pose (HTTP ${response.status}).`);
  const buffer = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const actual = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (actual !== expectedSha256) throw new Error('Model pose không khớp SHA-256. Từ chối dùng.');
  return new Uint8Array(buffer);
}

async function init(request: Extract<PoseWorkerRequest, { type: 'init' }>) {
  const bytes = await verifiedModelBytes(request.modelUrl, request.sha256);
  await ensureModuleFactory(request.loaderUrl);
  landmarker = await PoseLandmarker.createFromOptions(
    // Empty loader path: MediaPipe skips loading and uses the ModuleFactory
    // installed above. The wasm binary is still located through this fileset.
    { wasmLoaderPath: '', wasmBinaryPath: request.wasmUrl },
    {
      baseOptions: { modelAssetBuffer: bytes, delegate: 'CPU' },
      runningMode: 'IMAGE',
      // Each crop is one person the detector already found.
      numPoses: 1,
    },
  );
  post({ type: 'ready', backend: 'cpu', modelBytes: bytes.length });
}

async function runFrame(request: Extract<PoseWorkerRequest, { type: 'frame' }>) {
  const { bitmap, crops } = request;
  try {
    if (!landmarker) throw new Error('Worker pose chưa sẵn sàng.');
    const startedAt = performance.now();
    const perPose = POSE_LANDMARK_COUNT * POSE_LANDMARK_STRIDE;
    const landmarks = new Float32Array(crops.length * perPose);
    const found = new Uint8Array(crops.length);

    for (let index = 0; index < crops.length; index += 1) {
      const crop = crops[index];
      if (crop.width < 2 || crop.height < 2) continue;
      const cropped = await createImageBitmap(bitmap, crop.x, crop.y, crop.width, crop.height);
      try {
        const side = Math.max(crop.width, crop.height);
        const padX = (side - crop.width) / 2, padY = (side - crop.height) / 2;
        const inputSide = Math.min(side, 768), resize = inputSide / side;
        let input: ImageBitmap | OffscreenCanvas = cropped;
        if (crop.width !== crop.height || resize < 1) {
          const square = new OffscreenCanvas(inputSide, inputSide);
          const context = square.getContext('2d');
          if (!context) throw new Error('Không tạo được ảnh vuông cho pose.');
          context.fillStyle = '#000';
          context.fillRect(0, 0, inputSide, inputSide);
          context.drawImage(cropped, padX * resize, padY * resize, crop.width * resize, crop.height * resize);
          input = square;
        }
        const result = landmarker.detect(input);
        const pose = result.landmarks[0];
        if (!pose || pose.length < POSE_LANDMARK_COUNT) continue;
        found[index] = 1;
        for (let j = 0; j < POSE_LANDMARK_COUNT; j += 1) {
          const at = index * perPose + j * POSE_LANDMARK_STRIDE;
          // Normalized to the crop; moved back into the frame the page scored.
          landmarks[at] = crop.x + pose[j].x * side - padX;
          landmarks[at + 1] = crop.y + pose[j].y * side - padY;
          landmarks[at + 2] = pose[j].visibility ?? 0;
        }
      } finally {
        cropped.close();
      }
    }

    post({
      type: 'result',
      generation: request.generation,
      frameId: request.frameId,
      captureTime: request.captureTime,
      latencyMs: performance.now() - startedAt,
      landmarks,
      found,
    }, [landmarks.buffer, found.buffer]);
  } catch (reason) {
    post({
      type: 'error',
      phase: 'frame',
      generation: request.generation,
      frameId: request.frameId,
      message: reason instanceof Error ? reason.message : String(reason),
    });
  } finally {
    bitmap.close();
  }
}

scope.addEventListener('message', (event: MessageEvent<PoseWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    void init(request).catch((reason) => {
      post({ type: 'error', phase: 'init', message: reason instanceof Error ? reason.message : String(reason) });
    });
    return;
  }
  if (request.type === 'frame') {
    void runFrame(request);
    return;
  }
  if (request.type === 'stop') {
    const closing = landmarker;
    landmarker = null;
    closing?.close();
  }
});
