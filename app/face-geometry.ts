export type FaceBox = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;
type Point = readonly [number, number];

export const FACE_DETECTOR_SIZE = 640;
export const FACE_CHIP_SIZE = 112;
export const FACE_VECTOR_SIZE = 128;

const ALIGNED_POINTS: readonly Point[] = [
  [38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041],
];

export function boxIntersection(a: FaceBox, b: FaceBox) {
  return Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
    * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
}

export function boxArea(box: FaceBox) {
  return (box.x2 - box.x1) * (box.y2 - box.y1);
}

export type DetectedFace = Readonly<{ box: FaceBox; landmarks: readonly Point[]; score: number }>;

/** YuNet's four output planes per stride, in the model's square input coordinates. */
export function decodeYuNet(tensors: Record<string, ArrayLike<number>>): DetectedFace[] {
  const candidates: DetectedFace[] = [];
  for (const stride of [8, 16, 32]) {
    const cells = FACE_DETECTOR_SIZE / stride;
    const count = cells * cells;
    const cls = tensors[`cls_${stride}`];
    const obj = tensors[`obj_${stride}`];
    const bounds = tensors[`bbox_${stride}`];
    const keypoints = tensors[`kps_${stride}`];
    if (cls?.length !== count || obj?.length !== count || bounds?.length !== count * 4 || keypoints?.length !== count * 10) {
      throw new Error('Đầu ra YuNet không đúng định dạng.');
    }
    for (let i = 0; i < count; i += 1) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (!(score >= 0.8)) continue;
      const col = i % cells;
      const row = Math.floor(i / cells);
      const centerX = (col + bounds[i * 4]) * stride;
      const centerY = (row + bounds[i * 4 + 1]) * stride;
      const halfWidth = Math.exp(bounds[i * 4 + 2]) * stride / 2;
      const halfHeight = Math.exp(bounds[i * 4 + 3]) * stride / 2;
      const box = { x1: centerX - halfWidth, y1: centerY - halfHeight, x2: centerX + halfWidth, y2: centerY + halfHeight };
      const landmarks: Point[] = ALIGNED_POINTS.map((_, point) => [
        (col + keypoints[i * 10 + point * 2]) * stride,
        (row + keypoints[i * 10 + point * 2 + 1]) * stride,
      ]);
      if (Object.values(box).every(Number.isFinite) && boxArea(box) > 0
        && landmarks.every((point) => point.every(Number.isFinite))) candidates.push({ box, landmarks, score });
    }
  }
  const faces: DetectedFace[] = [];
  for (const face of candidates.sort((a, b) => b.score - a.score).slice(0, 200)) {
    if (faces.some(({ box }) => {
      const intersection = boxIntersection(box, face.box);
      return intersection / (boxArea(box) + boxArea(face.box) - intersection) > 0.3;
    })) continue;
    faces.push(face);
  }
  return faces;
}

/** Least-squares rotation, scale and translation from source landmarks to SFace's 112px crop. */
export function faceAlignment(points: readonly Point[]): [number, number, number, number, number, number] | null {
  if (points.length !== ALIGNED_POINTS.length) return null;
  const mean = (values: readonly Point[], axis: 0 | 1) =>
    values.reduce((sum, point) => sum + point[axis], 0) / values.length;
  const sourceX = mean(points, 0);
  const sourceY = mean(points, 1);
  const targetX = mean(ALIGNED_POINTS, 0);
  const targetY = mean(ALIGNED_POINTS, 1);
  let real = 0;
  let imaginary = 0;
  let variance = 0;
  points.forEach(([x, y], index) => {
    const dx = x - sourceX;
    const dy = y - sourceY;
    const tx = ALIGNED_POINTS[index][0] - targetX;
    const ty = ALIGNED_POINTS[index][1] - targetY;
    real += dx * tx + dy * ty;
    imaginary += dx * ty - dy * tx;
    variance += dx * dx + dy * dy;
  });
  if (!(variance > 0)) return null;
  const a = real / variance;
  const b = imaginary / variance;
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.hypot(a, b) < 0.01) return null;
  return [a, b, -b, a, targetX - a * sourceX + b * sourceY, targetY - b * sourceX - a * sourceY];
}

export function normalizeFaceVector(values: ArrayLike<number>): number[] | null {
  if (values.length !== FACE_VECTOR_SIZE) return null;
  const norm = Math.hypot(...Array.from(values));
  if (!Number.isFinite(norm) || norm < 1e-6) return null;
  return Array.from(values, (x) => x / norm);
}
