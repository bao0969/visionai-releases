/// <reference lib="webworker" />

/**
 * Face detection (YuNet), face embedding (AdaFace IR-101) and clothing
 * signatures, in an ONNX Runtime realm of its own so a fault here cannot reach
 * the page's detectors (the same isolation as app/knife-worker.ts). The
 * detector runs on WASM; AdaFace (about 12 GFLOP per face) on WebGPU when this
 * worker gets an adapter, otherwise on multi-threaded WASM.
 *
 * It names nobody. It returns embeddings and histograms; the page's
 * PersonIdentityTracker (lib/ai/person-identity.ts) decides, over several
 * frames, who someone is. No pixels leave this worker.
 */

import { appearanceSignature } from '../lib/ai/appearance.ts';
import {
  ADAFACE_EMBEDDING_SIZE as EMBEDDING_DIMENSIONS, FACE_INPUT, YUNET_INPUT, adafaceTensor, decodeYunet, embeddingWithQuality, usableFace, yunetScale, yunetTensor,
  type FaceBox, type Pixels,
} from '../lib/ai/face-pipeline.ts';
import { competingFaces, faceOutsideBody, faceTrackTransfers, type FaceTrackResult, type FaceWorkerRequest, type FaceWorkerResponse, type Rect } from './face-protocol.ts';

type OrtWeb = typeof import('onnxruntime-web/webgpu');
type Session = Awaited<ReturnType<OrtWeb['InferenceSession']['create']>>;

const scope = self as unknown as DedicatedWorkerGlobalScope;
let ort: OrtWeb | null = null;
let embedderBackend: 'webgpu' | 'wasm' = 'wasm';
let detector: Session | null = null;
let embedder: Session | null = null;
const square = new OffscreenCanvas(YUNET_INPUT, YUNET_INPUT);
const squareContext = square.getContext('2d', { willReadFrequently: true })!;
const body = new OffscreenCanvas(128, 256);
const bodyContext = body.getContext('2d', { willReadFrequently: true })!;
let detectorInput: Float32Array | undefined;
let embedInput: Float32Array | undefined;

/** Smallest face, in source pixels, worth an embedding. Measured on LFW faces
 * shrunk to 24/32/40 px and JPEG-compressed (reports/face-identity-20261125.md):
 * no different-person pair reached 0.40 at any size, while same-person
 * matches missed 27%/8%/3.5% of the time. Small faces therefore delay a name
 * rather than give a wrong one; below 24 px the detector rarely finds them. */
const MIN_FACE_SOURCE_PX = 24;
const MAX_UPSCALE = 4;

function post(message: FaceWorkerResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

async function verifiedBytes(url: string, sha256: string): Promise<Uint8Array> {
  const response = await fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Không tải được model khuôn mặt (HTTP ${response.status}).`);
  const buffer = await response.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (digest !== sha256) throw new Error('Model khuôn mặt không khớp SHA-256 đã khai báo. Từ chối dùng.');
  return new Uint8Array(buffer);
}

async function probeEmbedder(candidate: Session) {
  const runtime = ort!;
  const out = await candidate.run({ [candidate.inputNames[0]]: new runtime.Tensor('float32', new Float32Array(3 * FACE_INPUT * FACE_INPUT), [1, 3, FACE_INPUT, FACE_INPUT]) });
  const data = out[candidate.outputNames[0]].data as Float32Array;
  if (data.length !== EMBEDDING_DIMENSIONS || !data.every(Number.isFinite)) throw new Error('Model khuôn mặt trả về kết quả không hợp lệ.');
}

async function init(request: Extract<FaceWorkerRequest, { type: 'init' }>) {
  ort = await import('onnxruntime-web/webgpu');
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.proxy = false;
  const [d, e, ...parts] = await Promise.all([verifiedBytes(request.detector.url, request.detector.sha256),
    verifiedBytes(request.embedder.url, request.embedder.sha256),
    ...request.embedder.externalData.map((file) => verifiedBytes(file.url, file.sha256))]);
  const externalData = request.embedder.externalData.map((file, i) => ({ path: file.path, data: parts[i] }));
  detector = await ort.InferenceSession.create(d, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  if ((navigator as Navigator & { gpu?: unknown }).gpu) {
    let candidate: Session | null = null;
    try {
      candidate = await ort.InferenceSession.create(e.slice(), { executionProviders: ['webgpu'], graphOptimizationLevel: 'all', externalData });
      await probeEmbedder(candidate);
      embedder = candidate;
      embedderBackend = 'webgpu';
    } catch {
      await candidate?.release().catch(() => undefined);
    }
  }
  if (!embedder) {
    embedder = await ort.InferenceSession.create(e, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', externalData });
    await probeEmbedder(embedder);
    embedderBackend = 'wasm';
  }
  post({ type: 'ready', modelBytes: d.length + e.length + parts.reduce((sum, p) => sum + p.length, 0), backend: embedderBackend });
}

/** Draw `region` of the bitmap into the 640 square (top-left), detect, and
 * embed its one usable face. Landmarks stay in square pixels, which is also
 * where the face is aligned from. */
async function findFace(bitmap: ImageBitmap, region: Rect, minSourcePx: number): Promise<{
  embedding: Float32Array; quality: number; face: FaceBox; faceRect: Rect;
} | null | 'none' | { multiple: Rect[] }> {
  if (!ort || !detector || !embedder) throw new Error('Worker khuôn mặt chưa sẵn sàng.');
  const scale = Math.min(yunetScale(region.width, region.height), MAX_UPSCALE);
  squareContext.fillStyle = '#000';
  squareContext.fillRect(0, 0, YUNET_INPUT, YUNET_INPUT);
  squareContext.drawImage(bitmap, region.x, region.y, region.width, region.height, 0, 0, region.width * scale, region.height * scale);
  const pixels: Pixels = squareContext.getImageData(0, 0, YUNET_INPUT, YUNET_INPUT);
  detectorInput = yunetTensor(pixels, detectorInput);
  const outputs = await detector.run({ [detector.inputNames[0]]: new ort.Tensor('float32', detectorInput, [1, 3, YUNET_INPUT, YUNET_INPUT]) });
  const faces = decodeYunet(outputs as never, 1);
  if (!faces.length) return 'none';
  const toFrame = (f: FaceBox): Rect => ({ x: region.x + f.x / scale, y: region.y + f.y / scale, width: f.width / scale, height: f.height / scale });
  const competing = competingFaces(faces, minSourcePx * scale);
  if (competing.length > 1) return { multiple: faces.map(toFrame) };
  const [face] = competing;
  if (face.width / scale < minSourcePx || !usableFace(face, minSourcePx * scale)) return null;
  embedInput = adafaceTensor(pixels, face.landmarks, embedInput);
  const out = await embedder.run({ [embedder.inputNames[0]]: new ort.Tensor('float32', embedInput, [1, 3, FACE_INPUT, FACE_INPUT]) });
  const { embedding, quality } = embeddingWithQuality(out[embedder.outputNames[0]].data as Float32Array, EMBEDDING_DIMENSIONS);
  return { embedding, quality, face, faceRect: toFrame(face) };
}

function clothing(bitmap: ImageBitmap, rect: Rect, skeleton: readonly (readonly [number, number, number])[] | null) {
  if (rect.width < 12 || rect.height < 30) return null;
  const scale = Math.min(1, 256 / rect.height);
  const w = Math.max(1, Math.round(rect.width * scale)), h = Math.max(1, Math.round(rect.height * scale));
  if (body.width !== w || body.height !== h) { body.width = w; body.height = h; }
  bodyContext.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height, 0, 0, w, h);
  const local = skeleton?.map(([x, y, v]) => [(x - rect.x) * scale, (y - rect.y) * scale, v] as const) ?? null;
  return appearanceSignature(bodyContext.getImageData(0, 0, w, h), { x1: 0, y1: 0, x2: w, y2: h }, local);
}

async function runFrame(request: Extract<FaceWorkerRequest, { type: 'frame' }>) {
  const { bitmap } = request;
  try {
    const started = performance.now();
    const tracks: FaceTrackResult[] = [];
    for (const target of request.targets) {
      const found = await findFace(bitmap, target.head, MIN_FACE_SOURCE_PX);
      const multiple = found && typeof found === 'object' && 'multiple' in found ? found.multiple : null;
      const face = found && typeof found === 'object' && 'embedding' in found ? found : null;
      const bounds = face?.faceRect;
      const body = target.body;
      const outside = !!bounds && faceOutsideBody(bounds, body);
      const ambiguous = !!multiple || outside;
      const signature = ambiguous ? null : clothing(bitmap, body, target.skeleton);
      tracks.push({
        trackId: target.trackId,
        embedding: ambiguous ? null : face?.embedding ?? null,
        faceScore: ambiguous ? null : face?.face.score ?? null,
        faceQuality: ambiguous ? null : face?.quality ?? null,
        faceRect: ambiguous ? undefined : bounds,
        ambiguous,
        seenFaces: multiple ?? undefined,
        upper: signature?.upper ?? null,
        lower: signature?.lower ?? null,
      });
    }
    post({ type: 'result', generation: request.generation, trackingEpoch: request.trackingEpoch, captureTime: request.captureTime, latencyMs: performance.now() - started, tracks }, faceTrackTransfers(tracks));
  } catch (reason) {
    post({ type: 'error', phase: 'frame', generation: request.generation, message: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    bitmap.close();
  }
}

async function enroll(request: Extract<FaceWorkerRequest, { type: 'enroll' }>) {
  const { bitmap } = request;
  try {
    const found = await findFace(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, 60);
    if (found === 'none') post({ type: 'enrolled', requestId: request.requestId, embedding: null, faces: 0, reason: 'Không thấy khuôn mặt nào.' });
    else if (found && 'multiple' in found) post({ type: 'enrolled', requestId: request.requestId, embedding: null, faces: 2,
      reason: 'Chỉ để một người trong khung hình khi đăng ký khuôn mặt.' });
    else if (!found) {
      post({ type: 'enrolled', requestId: request.requestId, embedding: null, faces: 1,
        reason: 'Khuôn mặt quá nhỏ hoặc quay nghiêng. Nhìn thẳng vào camera, lại gần hơn.' });
    } else post({ type: 'enrolled', requestId: request.requestId, embedding: found.embedding, quality: found.quality, faces: 1, reason: null }, [found.embedding.buffer]);
  } catch (reason) {
    post({ type: 'error', phase: 'enroll', requestId: request.requestId, message: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    bitmap.close();
  }
}

// One job at a time: the sessions are not re-entrant.
let queue: Promise<void> = Promise.resolve();
scope.addEventListener('message', (event: MessageEvent<FaceWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    void init(request).catch((reason) => post({ type: 'error', phase: 'init', message: reason instanceof Error ? reason.message : String(reason) }));
  } else if (request.type === 'frame') {
    queue = queue.then(() => runFrame(request));
  } else if (request.type === 'enroll') {
    queue = queue.then(() => enroll(request));
  } else if (request.type === 'stop') {
    void detector?.release?.();
    void embedder?.release?.();
    detector = null;
    embedder = null;
  }
});
