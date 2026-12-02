/**
 * Face detection and embedding arithmetic for known-person recognition.
 *
 * Models (public/models/face/, pinned in app/face-assets.ts):
 * - YuNet 2023mar (MIT), a 640x640 face detector with five landmarks;
 * - SFace 2021dec (Apache-2.0), a MobileFaceNet giving a 128-d embedding of a
 *   112x112 face aligned on those landmarks.
 *
 * Everything here is plain arithmetic on pixel buffers so it runs the same in
 * the face worker and in Node tests, and is checked against OpenCV's own
 * FaceDetectorYN / FaceRecognizerSF (reports/face-identity-20261125.md: the
 * OpenCV pipeline scores 99.42% on the 6,000 LFW pairs; this port is held to
 * its embeddings by tests/fixtures/face-parity.json).
 *
 * Nothing here decides who someone is. lib/ai/person-identity.ts does, with
 * several matches over time, never one frame.
 */

export const YUNET_INPUT = 640;
export const SFACE_INPUT = 112;
/** SFace (until 2026-12-02) embedding size. */
export const EMBEDDING_SIZE = 128;
/** AdaFace IR-101: same 112x112 aligned crop, RGB scaled to [-1, 1], 512-d out. */
export const FACE_INPUT = 112;
export const ADAFACE_EMBEDDING_SIZE = 512;
const STRIDES = [8, 16, 32] as const;

/** SFace's published cosine threshold for "same person" (OpenCV zoo). On LFW
 * at this value: 0.07% of different-person pairs accepted, 1.5% of same-person
 * pairs rejected. The identity layer adds a margin and repeated agreement on top. */
export const SFACE_SAME_PERSON_COSINE = 0.363;

/** OpenCV's ArcFace-style 112x112 template: eyes, nose tip, mouth corners. */
const TEMPLATE: readonly (readonly [number, number])[] = [
  [38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041],
];

export type FaceBox = Readonly<{
  x: number; y: number; width: number; height: number; score: number;
  /** right eye, left eye, nose tip, right mouth corner, left mouth corner (image pixels). */
  landmarks: readonly (readonly [number, number])[];
}>;

/** RGBA pixels, row-major, as ImageData gives them. */
export type Pixels = Readonly<{ data: Uint8ClampedArray | Uint8Array; width: number; height: number }>;

/** Scale that fits a width x height image inside the 640x640 detector input,
 * drawn at the top-left corner with the rest left black — what OpenCV's
 * detector effectively sees after padding to its input size. */
export function yunetScale(width: number, height: number): number {
  return Math.min(YUNET_INPUT / width, YUNET_INPUT / height);
}

/** Detector input: BGR planes, 0-255, no normalisation (cv::dnn::blobFromImage
 * with scale 1 and no mean, as FaceDetectorYN uses). `pixels` must already be
 * the 640x640 letterboxed frame. */
export function yunetTensor(pixels: Pixels, out?: Float32Array): Float32Array {
  const plane = YUNET_INPUT * YUNET_INPUT;
  if (pixels.width !== YUNET_INPUT || pixels.height !== YUNET_INPUT) throw new Error('YuNet cần ảnh 640x640.');
  const tensor = out && out.length === 3 * plane ? out : new Float32Array(3 * plane);
  const d = pixels.data;
  for (let i = 0; i < plane; i += 1) {
    tensor[i] = d[4 * i + 2];
    tensor[plane + i] = d[4 * i + 1];
    tensor[2 * plane + i] = d[4 * i];
  }
  return tensor;
}

export type YunetOutputs = Readonly<Record<string, Readonly<{ data: ArrayLike<number> }>>>;

function iou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.max(1e-6, a.width * a.height + b.width * b.height - inter);
}

/**
 * Decode YuNet's twelve outputs exactly as OpenCV's FaceDetectorYN does
 * (score = sqrt(cls * obj), centre and landmarks offset from the anchor cell,
 * log-space size), then greedy NMS. `scale` maps 640-space back to the image
 * that was letterboxed (see yunetScale).
 */
export function decodeYunet(
  outputs: YunetOutputs,
  scale: number,
  scoreThreshold = 0.6,
  nmsThreshold = 0.3,
  topK = 50,
): FaceBox[] {
  const faces: FaceBox[] = [];
  for (const stride of STRIDES) {
    const cols = YUNET_INPUT / stride;
    const rows = YUNET_INPUT / stride;
    const cls = outputs[`cls_${stride}`]?.data, obj = outputs[`obj_${stride}`]?.data;
    const bbox = outputs[`bbox_${stride}`]?.data, kps = outputs[`kps_${stride}`]?.data;
    if (!cls || !obj || !bbox || !kps) throw new Error(`Thiếu đầu ra YuNet stride ${stride}.`);
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
        if (score < scoreThreshold) continue;
        const cx = (c + bbox[4 * i]) * stride, cy = (r + bbox[4 * i + 1]) * stride;
        const w = Math.exp(bbox[4 * i + 2]) * stride, h = Math.exp(bbox[4 * i + 3]) * stride;
        const landmarks: [number, number][] = [];
        for (let n = 0; n < 5; n += 1) {
          landmarks.push([((kps[10 * i + 2 * n] + c) * stride) / scale, ((kps[10 * i + 2 * n + 1] + r) * stride) / scale]);
        }
        faces.push({ x: (cx - w / 2) / scale, y: (cy - h / 2) / scale, width: w / scale, height: h / scale, score, landmarks });
      }
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const kept: FaceBox[] = [];
  for (const face of faces) {
    if (kept.every((other) => iou(face, other) <= nmsThreshold)) kept.push(face);
    if (kept.length >= topK) break;
  }
  return kept;
}

/**
 * The similarity transform (rotation, uniform scale, translation) taking the
 * five detected landmarks onto the template, least squares (Umeyama), as a 2x3
 * matrix [a, -b, tx; b, a, ty] mapping source pixels to aligned pixels.
 */
export function alignmentMatrix(landmarks: readonly (readonly [number, number])[]): [number, number, number, number, number, number] {
  if (landmarks.length !== 5) throw new Error('Cần đủ 5 điểm mốc khuôn mặt.');
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < 5; i += 1) { sx += landmarks[i][0]; sy += landmarks[i][1]; dx += TEMPLATE[i][0]; dy += TEMPLATE[i][1]; }
  sx /= 5; sy /= 5; dx /= 5; dy /= 5;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < 5; i += 1) {
    const px = landmarks[i][0] - sx, py = landmarks[i][1] - sy;
    const qx = TEMPLATE[i][0] - dx, qy = TEMPLATE[i][1] - dy;
    num1 += px * qx + py * qy;
    num2 += px * qy - py * qx;
    den += px * px + py * py;
  }
  if (den < 1e-9) throw new Error('Điểm mốc khuôn mặt trùng nhau.');
  const a = num1 / den, b = num2 / den;
  return [a, -b, dx - (a * sx - b * sy), b, a, dy - (b * sx + a * sy)];
}

/**
 * SFace input: the face warped into 112x112 with bilinear sampling (outside
 * the image is black, as cv::warpAffine's default border), RGB planes 0-255
 * (FaceRecognizerSF swaps BGR to RGB and does not normalise).
 */
export function alignedFaceTensor(pixels: Pixels, landmarks: readonly (readonly [number, number])[], out?: Float32Array): Float32Array {
  const [a, nb, tx, b, , ty] = alignmentMatrix(landmarks);
  // Inverse of [a -b; b a]: (1/(a²+b²)) [a b; -b a].
  const det = a * a + b * b;
  const ia = a / det, ib = b / det;
  const plane = SFACE_INPUT * SFACE_INPUT;
  const tensor = out && out.length === 3 * plane ? out : new Float32Array(3 * plane);
  const { data, width, height } = pixels;
  void nb;
  for (let y = 0; y < SFACE_INPUT; y += 1) {
    for (let x = 0; x < SFACE_INPUT; x += 1) {
      const u = x - tx, v = y - ty;
      const srcX = ia * u + ib * v;
      const srcY = -ib * u + ia * v;
      const x0 = Math.floor(srcX), y0 = Math.floor(srcY);
      const fx = srcX - x0, fy = srcY - y0;
      const o = y * SFACE_INPUT + x;
      for (let ch = 0; ch < 3; ch += 1) {
        let value = 0;
        for (const [ox, oy, wgt] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]] as const) {
          const px = x0 + ox, py = y0 + oy;
          if (wgt === 0 || px < 0 || py < 0 || px >= width || py >= height) continue;
          value += wgt * data[4 * (py * width + px) + ch];
        }
        tensor[ch * plane + o] = value;
      }
    }
  }
  return tensor;
}

/** AdaFace input from an aligned crop: RGB, (v / 255 - 0.5) / 0.5. */
export function adafaceTensor(pixels: Pixels, landmarks: readonly (readonly [number, number])[], out?: Float32Array): Float32Array {
  const tensor = alignedFaceTensor(pixels, landmarks, out);
  for (let i = 0; i < tensor.length; i += 1) tensor[i] = tensor[i] / 127.5 - 1;
  return tensor;
}

/** Unit vector and the raw norm. AdaFace's norm grows with face quality (sharp,
 * frontal, well lit), so it doubles as a quality score. */
export function embeddingWithQuality(values: ArrayLike<number>, size = ADAFACE_EMBEDDING_SIZE): { embedding: Float32Array; quality: number } {
  if (values.length !== size) throw new Error(`Vector khuôn mặt phải có ${size} số.`);
  let norm = 0;
  for (let i = 0; i < values.length; i += 1) norm += values[i] * values[i];
  norm = Math.sqrt(norm);
  if (!(norm > 0) || !Number.isFinite(norm)) throw new Error('Vector khuôn mặt không hợp lệ.');
  const embedding = new Float32Array(size);
  for (let i = 0; i < values.length; i += 1) embedding[i] = values[i] / norm;
  return { embedding, quality: norm };
}

export function normalizeEmbedding(values: ArrayLike<number>): Float32Array {
  if (values.length !== EMBEDDING_SIZE) throw new Error(`Vector khuôn mặt phải có ${EMBEDDING_SIZE} số.`);
  let norm = 0;
  for (let i = 0; i < values.length; i += 1) norm += values[i] * values[i];
  norm = Math.sqrt(norm);
  if (!(norm > 0) || !Number.isFinite(norm)) throw new Error('Vector khuôn mặt không hợp lệ.');
  const out = new Float32Array(EMBEDDING_SIZE);
  for (let i = 0; i < values.length; i += 1) out[i] = values[i] / norm;
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

/** A face big and frontal enough to be worth comparing. Tiny or profile faces
 * give embeddings that match nobody reliably, so they are not used at all
 * rather than counted as "unknown". */
export function usableFace(face: FaceBox, minSidePx = 40): boolean {
  if (face.width < minSidePx || face.height < minSidePx) return false;
  const [re, le, nose] = face.landmarks;
  const eyeSpan = Math.abs(le[0] - re[0]);
  if (eyeSpan < 0.25 * face.width) return false;
  // Nose between the eyes horizontally: a strongly turned head fails this.
  const lo = Math.min(re[0], le[0]), hi = Math.max(re[0], le[0]);
  return nose[0] > lo - 0.1 * eyeSpan && nose[0] < hi + 0.1 * eyeSpan;
}
