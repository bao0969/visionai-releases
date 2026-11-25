/// <reference lib="webworker" />

import { FACE_MODELS } from './desktop-face-assets.ts';
import { decodeYuNet, faceAlignment, FACE_CHIP_SIZE, FACE_DETECTOR_SIZE, normalizeFaceVector } from './face-geometry.ts';
import type { FaceScan, FaceWorkerRequest, FaceWorkerResponse } from './desktop-face-protocol.ts';
import { fetchModelBytes } from './vision-base.ts';

type Ort = typeof import('onnxruntime-web/wasm');
type Session = Awaited<ReturnType<Ort['InferenceSession']['create']>>;
const worker = self as unknown as DedicatedWorkerGlobalScope;

function post(message: FaceWorkerResponse) {
  worker.postMessage(message);
}

function inputPixels(context: OffscreenCanvasRenderingContext2D, size: number, blueFirst: boolean) {
  const pixels = context.getImageData(0, 0, size, size).data;
  const area = size * size;
  const input = new Float32Array(area * 3);
  for (let i = 0; i < area; i += 1) {
    input[i] = pixels[i * 4 + (blueFirst ? 2 : 0)];
    input[area + i] = pixels[i * 4 + 1];
    input[area * 2 + i] = pixels[i * 4 + (blueFirst ? 0 : 2)];
  }
  return input;
}

async function startModels() {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  const weights = await Promise.all(Object.values(FACE_MODELS).map((asset) =>
    fetchModelBytes(`${asset.url}?v=${asset.sha256.slice(0, 12)}`, asset.sha256)));
  const session = (bytes: Uint8Array) => ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    logSeverityLevel: 3,
  });
  const detector = await session(weights[0].bytes);
  const recognizer = await session(weights[1].bytes);
  const canvas = (size: number) =>
    new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true, alpha: false });
  const detectionContext = canvas(FACE_DETECTOR_SIZE);
  const chipContext = canvas(FACE_CHIP_SIZE);
  if (!detectionContext || !chipContext) throw new Error('Không tạo được canvas cho model khuôn mặt.');
  return { ort, detector, recognizer, detectionContext, chipContext };
}

type Models = Awaited<ReturnType<typeof startModels>>;

function feed(ort: Ort, session: Session, context: OffscreenCanvasRenderingContext2D, size: number, blueFirst: boolean) {
  return session.run({
    [session.inputNames[0]]: new ort.Tensor('float32', inputPixels(context, size, blueFirst), [1, 3, size, size]),
  });
}

async function scanFrame(models: Models, image: ImageBitmap): Promise<FaceScan> {
  const { ort, detector, recognizer, detectionContext, chipContext } = models;
  const size = FACE_DETECTOR_SIZE;
  const scale = size / Math.max(image.width, image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const padX = (size - width) / 2;
  const padY = (size - height) / 2;
  detectionContext.clearRect(0, 0, size, size);
  detectionContext.drawImage(image, padX, padY, width, height);
  const output = await feed(ort, detector, detectionContext, size, true);
  const tensors: Record<string, Float32Array> = {};
  for (const [name, tensor] of Object.entries(output)) {
    if (tensor.data instanceof Float32Array) tensors[name] = tensor.data;
  }
  const facesInFrame = decodeYuNet(tensors).filter(({ box }) => {
    const x = (box.x1 + box.x2) / 2;
    const y = (box.y1 + box.y2) / 2;
    return x >= padX && x < padX + width && y >= padY && y < padY + height;
  });
  const faces: Array<FaceScan['faces'][number]> = [];
  for (const face of facesInFrame.slice(0, 6)) {
    const x = (value: number) => (value - padX) / scale;
    const y = (value: number) => (value - padY) / scale;
    const boxPixels = { x1: x(face.box.x1), y1: y(face.box.y1), x2: x(face.box.x2), y2: y(face.box.y2) };
    const unit = (value: number) => Math.max(0, Math.min(1, value));
    const box = {
      x1: unit(boxPixels.x1 / image.width), y1: unit(boxPixels.y1 / image.height),
      x2: unit(boxPixels.x2 / image.width), y2: unit(boxPixels.y2 / image.height),
    };
    const points = face.landmarks.map(([px, py]) => [x(px), y(py)] as const);
    const cropIsUsable = !(Math.min(boxPixels.x2 - boxPixels.x1, boxPixels.y2 - boxPixels.y1) < 36
      || points.some(([px, py]) => px < 0 || py < 0 || px >= image.width || py >= image.height)
      || Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]) < 12);
    const transform = cropIsUsable ? faceAlignment(points) : null;
    if (!transform) {
      faces.push({ box, vector: null });
      continue;
    }
    chipContext.resetTransform();
    chipContext.clearRect(0, 0, FACE_CHIP_SIZE, FACE_CHIP_SIZE);
    chipContext.setTransform(...transform);
    chipContext.drawImage(image, 0, 0);
    const { fc1 } = await feed(ort, recognizer, chipContext, FACE_CHIP_SIZE, false);
    const vector = fc1?.data instanceof Float32Array && normalizeFaceVector(fc1.data);
    if (!vector) throw new Error('Đầu ra SFace không đúng định dạng.');
    faces.push({ box, vector });
  }
  return { faceCount: facesInFrame.length, faces };
}

let models: Models | null = null;
worker.onmessage = async (event: MessageEvent<FaceWorkerRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'init') {
      models = await startModels();
      post({ type: 'ready' });
      return;
    }
    if (!models) throw new Error('Model khuôn mặt chưa sẵn sàng.');
    post({ type: 'result', id: request.id, scan: await scanFrame(models, request.bitmap) });
  } catch {
    post({ type: 'error' });
  } finally {
    if (request.type === 'frame') request.bitmap.close();
  }
};
