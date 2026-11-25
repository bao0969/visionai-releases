/**
 * Clothing signature of one person: colour histograms of the upper and lower
 * body, used by lib/ai/person-identity.ts to recognise someone again when their
 * face is not visible. It describes clothes, not a body: it is meant for "the
 * same person later today", and fails across a change of clothes or under very
 * different light.
 *
 * Regions come from the pose skeleton when shoulders and hips are visible
 * (torso between them; legs from hips to knees/ankles), otherwise from fixed
 * fractions of the person box. Each region is binned in HSV: chromatic pixels
 * by hue x saturation, near-grey pixels (black, white, grey clothes) by value,
 * so a black shirt and a white shirt do not look alike.
 */

import type { AppearanceSignature } from './person-identity.ts';

export const HUE_BINS = 8;
export const SAT_BINS = 3;
export const GREY_BINS = 4;
export const SIGNATURE_BINS = HUE_BINS * SAT_BINS + GREY_BINS;

export type Rgba = Readonly<{ data: Uint8ClampedArray | Uint8Array; width: number; height: number }>;
export type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;
/** MediaPipe 33 joints [x, y, visibility] in the same pixel space as `pixels`. */
export type Skeleton = readonly (readonly [number, number, number])[];

const VISIBLE = 0.5;
const MIN_PIXELS = 60;

function bin(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const v = max / 255;
  const s = max === 0 ? 0 : (max - min) / max;
  if (s < 0.25 || v < 0.2) return HUE_BINS * SAT_BINS + Math.min(GREY_BINS - 1, Math.floor(v * GREY_BINS));
  let h: number;
  const d = max - min;
  if (max === r) h = ((g - b) / d + 6) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  const hb = Math.min(HUE_BINS - 1, Math.floor((h / 6) * HUE_BINS));
  const sb = Math.min(SAT_BINS - 1, Math.floor(((s - 0.25) / 0.75) * SAT_BINS));
  return hb * SAT_BINS + sb;
}

/** Normalised histogram of a rectangle, or null when it holds too few pixels to mean anything. */
export function regionHistogram(pixels: Rgba, box: Box): Float32Array | null {
  const x1 = Math.max(0, Math.floor(box.x1)), y1 = Math.max(0, Math.floor(box.y1));
  const x2 = Math.min(pixels.width, Math.ceil(box.x2)), y2 = Math.min(pixels.height, Math.ceil(box.y2));
  if (x2 <= x1 || y2 <= y1) return null;
  // Sample on a grid: a few hundred pixels describe a colour distribution as well as all of them.
  const step = Math.max(1, Math.floor(Math.sqrt(((x2 - x1) * (y2 - y1)) / 900)));
  const hist = new Float32Array(SIGNATURE_BINS);
  let count = 0;
  for (let y = y1; y < y2; y += step) {
    for (let x = x1; x < x2; x += step) {
      const i = 4 * (y * pixels.width + x);
      hist[bin(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2])] += 1;
      count += 1;
    }
  }
  if (count < MIN_PIXELS) return null;
  for (let i = 0; i < hist.length; i += 1) hist[i] /= count;
  return hist;
}

function shrink(box: Box, fx: number, fy: number): Box {
  const w = box.x2 - box.x1, h = box.y2 - box.y1;
  return { x1: box.x1 + fx * w, x2: box.x2 - fx * w, y1: box.y1 + fy * h, y2: box.y2 - fy * h };
}

/** Upper/lower body rectangles: skeleton first, person-box fractions otherwise. */
export function bodyRegions(person: Box, skeleton?: Skeleton | null): { upper: Box; lower: Box; source: 'pose' | 'box' } {
  const ok = (j: number) => Boolean(skeleton && skeleton[j] && skeleton[j][2] >= VISIBLE);
  if (skeleton && [11, 12, 23, 24].every(ok)) {
    const xs = [11, 12, 23, 24].map((j) => skeleton[j][0]);
    const shoulderY = (skeleton[11][1] + skeleton[12][1]) / 2, hipY = (skeleton[23][1] + skeleton[24][1]) / 2;
    if (hipY - shoulderY > 8) {
      const upper = shrink({ x1: Math.min(...xs), x2: Math.max(...xs), y1: shoulderY, y2: hipY }, 0.1, 0.1);
      const legEnd = [27, 28].every(ok) ? (skeleton[27][1] + skeleton[28][1]) / 2
        : [25, 26].every(ok) ? (skeleton[25][1] + skeleton[26][1]) / 2 : Math.min(person.y2, hipY + 0.8 * (hipY - shoulderY));
      const lower = shrink({ x1: Math.min(xs[2], xs[3]) - 0.1 * (hipY - shoulderY), x2: Math.max(xs[2], xs[3]) + 0.1 * (hipY - shoulderY),
        y1: hipY, y2: legEnd }, 0.05, 0.08);
      return { upper, lower, source: 'pose' };
    }
  }
  const w = person.x2 - person.x1, h = person.y2 - person.y1;
  return {
    upper: { x1: person.x1 + 0.25 * w, x2: person.x2 - 0.25 * w, y1: person.y1 + 0.2 * h, y2: person.y1 + 0.5 * h },
    lower: { x1: person.x1 + 0.28 * w, x2: person.x2 - 0.28 * w, y1: person.y1 + 0.58 * h, y2: person.y1 + 0.88 * h },
    source: 'box',
  };
}

function samplePoints(pixels: Rgba, points: readonly (readonly [number, number])[]): Float32Array | null {
  const hist = new Float32Array(SIGNATURE_BINS);
  let count = 0;
  for (const [px, py] of points) {
    const x = Math.round(px), y = Math.round(py);
    if (x < 0 || y < 0 || x >= pixels.width || y >= pixels.height) continue;
    const i = 4 * (y * pixels.width + x);
    hist[bin(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2])] += 1;
    count += 1;
  }
  if (count < MIN_PIXELS) return null;
  for (let i = 0; i < hist.length; i += 1) hist[i] /= count;
  return hist;
}

/**
 * Colour samples taken on the body itself rather than in a rectangle around
 * it: a grid inside the shoulder-hip quadrilateral (shrunk towards its centre)
 * and short bands along each thigh and shin. A rectangle round a person seen
 * from the side is mostly wall; these points mostly are not. Null when the
 * shoulders and hips are not all visible.
 */
export function poseSamplePoints(skeleton: Skeleton): { upper: [number, number][]; lower: [number, number][] } | null {
  const ok = (j: number) => Boolean(skeleton[j] && skeleton[j][2] >= VISIBLE);
  if (![11, 12, 23, 24].every(ok)) return null;
  const p = (j: number) => [skeleton[j][0], skeleton[j][1]] as const;
  const [ls, rs, lh, rh] = [p(11), p(12), p(23), p(24)];
  const torso = Math.hypot((ls[0] + rs[0]) / 2 - (lh[0] + rh[0]) / 2, (ls[1] + rs[1]) / 2 - (lh[1] + rh[1]) / 2);
  if (torso < 8) return null;
  const upper: [number, number][] = [];
  const N = 14;
  for (let a = 0; a < N; a += 1) {
    const u = 0.2 + 0.6 * (a / (N - 1));
    for (let b = 0; b < N; b += 1) {
      const v = 0.12 + 0.76 * (b / (N - 1));
      const top = [ls[0] + (rs[0] - ls[0]) * u, ls[1] + (rs[1] - ls[1]) * u];
      const bottom = [lh[0] + (rh[0] - lh[0]) * u, lh[1] + (rh[1] - lh[1]) * u];
      upper.push([top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v]);
    }
  }
  const lower: [number, number][] = [];
  const band = 0.08 * torso;
  for (const [hip, knee, ankle] of [[23, 25, 27], [24, 26, 28]] as const) {
    const segments: [readonly [number, number], readonly [number, number]][] = [];
    if (ok(knee)) {
      segments.push([p(hip), p(knee)]);
      if (ok(ankle)) segments.push([p(knee), p(ankle)]);
    }
    for (const [from, to] of segments) {
      const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (len < 4) continue;
      const nx = -(to[1] - from[1]) / len, ny = (to[0] - from[0]) / len;
      for (let k = 1; k <= 12; k += 1) {
        const t = 0.1 + 0.8 * (k / 13);
        for (const off of [-band, 0, band]) {
          lower.push([from[0] + (to[0] - from[0]) * t + nx * off, from[1] + (to[1] - from[1]) * t + ny * off]);
        }
      }
    }
  }
  return { upper, lower };
}

/** Signature of one person in one frame, or null when the body is too small or cut off. */
export function appearanceSignature(pixels: Rgba, person: Box, skeleton?: Skeleton | null): AppearanceSignature | null {
  if (person.x2 - person.x1 < 24 || person.y2 - person.y1 < 60) return null;
  const onBody = skeleton ? poseSamplePoints(skeleton) : null;
  if (onBody) {
    const upper = samplePoints(pixels, onBody.upper);
    const lower = samplePoints(pixels, onBody.lower);
    // Legs hidden (desk, crop): the torso alone still describes the person.
    if (upper) return { upper, lower: lower ?? upper };
  }
  const regions = bodyRegions(person, null);
  const upper = regionHistogram(pixels, regions.upper);
  const lower = regionHistogram(pixels, regions.lower);
  if (!upper || !lower) return null;
  return { upper, lower };
}
