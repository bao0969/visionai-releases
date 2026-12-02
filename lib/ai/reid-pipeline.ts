/**
 * Body re-identification (OSNet-AIN, public/models/reid/): crop preprocessing,
 * embedding maths and which crops are clean enough to describe one person.
 *
 * Pure functions, shared by the worker (app/reid-worker.ts), the enrolment
 * capture and the tests, so the browser and the threshold measurement
 * (reports/person-reid-20261130.md) prepare crops the same way.
 */

export const REID_WIDTH = 128;
export const REID_HEIGHT = 256;
export const REID_DIMENSIONS = 512;
const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

export type Pixels = Readonly<{ data: ArrayLike<number>; width: number; height: number }>;
export type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

/** RGBA pixels of one 128x256 crop -> CHW float32, RGB in [0,1], ImageNet-normalised,
 * written at `offset` (in crops) of `out` so a batch shares one buffer. */
export function reidTensor(pixels: Pixels, out: Float32Array, offset = 0): Float32Array {
  if (pixels.width !== REID_WIDTH || pixels.height !== REID_HEIGHT) throw new Error('Crop re-ID phải là 128x256.');
  const area = REID_WIDTH * REID_HEIGHT;
  const base = offset * 3 * area;
  if (out.length < base + 3 * area) throw new Error('Bộ đệm re-ID quá nhỏ.');
  const { data } = pixels;
  for (let i = 0; i < area; i += 1) {
    for (let c = 0; c < 3; c += 1) out[base + c * area + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  }
  return out;
}

/** L2-normalised copy, or null for a degenerate (zero/NaN) vector. */
export function normalizeReid(values: ArrayLike<number>): Float32Array | null {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] * values[i];
  const norm = Math.sqrt(sum);
  if (!(norm > 1e-6) || !Number.isFinite(norm)) return null;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = values[i] / norm;
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

/** Normalised mean of unit vectors: the track's (or person's) body descriptor. */
export function meanEmbedding(samples: readonly ArrayLike<number>[]): Float32Array | null {
  if (!samples.length) return null;
  const out = new Float32Array(samples[0].length);
  for (const sample of samples) for (let i = 0; i < out.length; i += 1) out[i] += sample[i];
  return normalizeReid(out);
}

function area(box: Box): number {
  return Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
}

function intersection(a: Box, b: Box): number {
  return Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
}

/** Share of `box` covered by people standing in front of it. On a wall or
 * ceiling camera the person nearer the camera has the lower feet (bigger y2);
 * their pixels are inside this crop and would teach this track their clothes.
 * A person behind (feet higher up) is hidden by this one and does not count. */
export function frontOcclusion(box: Box, others: readonly Box[]): number {
  const own = area(box);
  if (!(own > 0)) return 1;
  const slack = 0.05 * (box.y2 - box.y1);
  let covered = 0;
  for (const other of others) {
    if (other.y2 < box.y2 - slack) continue; // behind this person
    covered += intersection(box, other);
  }
  return Math.min(1, covered / own);
}

/** Up to `k` samples that differ most from each other (farthest-point order,
 * starting from the one nearest the mean): an enrolment video gives many near
 * duplicates of a front view and a few of the back, and the few matter most. */
export function selectDiverse<T>(samples: readonly T[], k: number, vector: (sample: T) => ArrayLike<number>): T[] {
  if (samples.length <= k) return [...samples];
  const mean = meanEmbedding(samples.map(vector));
  if (!mean) return samples.slice(0, k);
  let first = 0;
  let firstScore = -Infinity;
  samples.forEach((sample, index) => {
    const score = cosine(vector(sample), mean);
    if (score > firstScore) { firstScore = score; first = index; }
  });
  const chosen = [first];
  const nearest = samples.map((sample) => cosine(vector(sample), vector(samples[first])));
  while (chosen.length < k) {
    let pick = -1;
    let lowest = Infinity;
    nearest.forEach((similarity, index) => {
      if (!chosen.includes(index) && similarity < lowest) { lowest = similarity; pick = index; }
    });
    if (pick < 0) break;
    chosen.push(pick);
    samples.forEach((sample, index) => { nearest[index] = Math.max(nearest[index], cosine(vector(sample), vector(samples[pick]))); });
  }
  return chosen.map((index) => samples[index]);
}
