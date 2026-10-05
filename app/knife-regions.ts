/**
 * Where in the frame the knife detector looks.
 *
 * Scoring the whole frame letterboxes it to 512 px, and on the office camera a
 * held knife then measures roughly 10-20 px. Measured on knife-v2's held-out
 * lab frames re-encoded like the 640-wide Imou sub-stream: knives of 20 px or
 * more in the model input are found in every frame, 12-20 px in 81%, under
 * 12 px in 49%. Scanning a crop around each person instead hands the model the
 * same pixels up to 1.6x larger. Measured with the production COCO person
 * detector and knife-v2 on the lab frames pulled back 3x (knife ~11 px in a
 * whole-frame scan): 25/57 frames found whole-frame, 52/57 in the person crop,
 * with no new false knife on 73 negatives. The upscale limit matters: crops
 * blown up 3.2x found only 28/57, worse than the whole frame — upscaling adds
 * blur the model never saw, not detail.
 *
 * Only the region a knife can be *held* in matters: a knife the association
 * cannot attach to a tracked person never raises the alert (see
 * associateKnivesToPeople, reach = top 60% of the person box). So when people
 * are present the person crops come first; the whole frame is added when the
 * machine has a run to spare (a large, close knife scored 57/57 whole-frame and
 * 55/57 in crops), and replaces the crops when there is nobody or a crop would
 * not enlarge anything.
 *
 * Pure geometry, so it is tested without a worker or a browser.
 */

import { decodeDetections, nonMaxSuppression, type Detection, type ManifestEntry } from './vision-base.ts';
import type { KnifeRegionOutput } from './knife-protocol.ts';

export type ScanRegion = Readonly<{ x: number; y: number; width: number; height: number }>;

/** Most regions one scan may contain. Each costs one model run in the worker. */
export const KNIFE_MAX_REGIONS = 3;

/** The most a crop is enlarged into the model input. 3.2x lost half the knives
 * the whole frame found; 1.6x was the best of 1.3x-3.2x on the lab frames. A
 * crop is grown to at least inputSize / this before scanning. */
export const KNIFE_MAX_UPSCALE = 1.6;

export function knifeMinCropSide(inputSize: number) {
  return Math.round(inputSize / KNIFE_MAX_UPSCALE);
}

/** A crop that enlarges the knife by less than this over the full frame is not
 * worth its own run; the whole frame is scanned instead. */
export const KNIFE_MIN_CROP_GAIN = 1.25;

/** The part of a person box a held knife can be in, as fractions of the box.
 * Wider and taller than the association's reach region (x +-0.25, y -0.15 to
 * +0.60) by about half a knife, so a knife whose centre is inside the reach
 * region is not cut in half by the crop edge. */
const REACH = { left: 0.45, right: 0.45, top: 0.20, bottom: 0.80 } as const;

type Box = { x1: number; y1: number; x2: number; y2: number };

const area = (box: Box) => Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);

function overlapOfSmaller(a: Box, b: Box) {
  const inter = area({
    x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
    x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2),
  });
  const smaller = Math.min(area(a), area(b));
  return smaller > 0 ? inter / smaller : 0;
}

function clampToSource(box: Box, width: number, height: number, minSide: number): Box {
  // Grow a too-small crop around its centre first, then slide it inside the
  // source rather than cutting it, so the minimum size survives the frame edge.
  const grow = (lo: number, hi: number, limit: number) => {
    const side = Math.min(limit, Math.max(hi - lo, minSide));
    let start = (lo + hi) / 2 - side / 2;
    start = Math.min(Math.max(0, start), limit - side);
    return [start, start + side] as const;
  };
  const [x1, x2] = grow(box.x1, box.x2, width);
  const [y1, y2] = grow(box.y1, box.y2, height);
  return { x1, y1, x2, y2 };
}

function toRegion(box: Box): ScanRegion {
  const x = Math.floor(box.x1);
  const y = Math.floor(box.y1);
  return { x, y, width: Math.ceil(box.x2) - x, height: Math.ceil(box.y2) - y };
}

/** The scale the model input gets from a region of this size. */
function inputScale(inputSize: number, width: number, height: number) {
  return Math.min(inputSize / width, inputSize / height);
}

export function planKnifeRegions(input: Readonly<{
  /** People in frame coordinates (the dashboard's frame canvas). */
  people: readonly Detection[];
  frameWidth: number;
  frameHeight: number;
  /** The pixels the worker receives. May be larger than the frame canvas when
   * the stream is higher resolution than the dashboard scores at. */
  sourceWidth: number;
  sourceHeight: number;
  inputSize: number;
  maxRegions: number;
  /** Which crops to take when there are more than `maxRegions`; advanced once
   * per scan so every person is scanned in turn. */
  rotation?: number;
}>): ScanRegion[] {
  const full: ScanRegion = { x: 0, y: 0, width: input.sourceWidth, height: input.sourceHeight };
  if (!input.people.length || input.maxRegions < 1) return [full];
  const k = input.sourceWidth / Math.max(1, input.frameWidth);
  const minSide = knifeMinCropSide(input.inputSize);

  let crops: Box[] = [...input.people]
    .sort((a, b) => b.score - a.score)
    .map((person) => {
      const width = Math.max(1, person.x2 - person.x1);
      const height = Math.max(1, person.y2 - person.y1);
      return clampToSource({
        x1: (person.x1 - width * REACH.left) * k,
        y1: (person.y1 - height * REACH.top) * k,
        x2: (person.x2 + width * REACH.right) * k,
        y2: (person.y1 + height * REACH.bottom) * k,
      }, input.sourceWidth, input.sourceHeight, minSide);
    });

  // Two people standing together would otherwise cost two runs over mostly the
  // same pixels, and a knife between them could be cut by both crop edges.
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < crops.length; i += 1) {
      for (let j = i + 1; j < crops.length; j += 1) {
        if (overlapOfSmaller(crops[i], crops[j]) < 0.3) continue;
        const union = {
          x1: Math.min(crops[i].x1, crops[j].x1), y1: Math.min(crops[i].y1, crops[j].y1),
          x2: Math.max(crops[i].x2, crops[j].x2), y2: Math.max(crops[i].y2, crops[j].y2),
        };
        crops = [...crops.slice(0, i), union, ...crops.slice(i + 1, j), ...crops.slice(j + 1)];
        merged = true;
        break outer;
      }
    }
  }

  const fullScale = inputScale(input.inputSize, input.sourceWidth, input.sourceHeight);
  // A person filling most of the frame is already as large as the model input
  // allows; cropping them would spend a run to gain nothing. The full frame
  // covers them instead, and is the first region so it is never rotated out.
  const gains = crops.filter((crop) => inputScale(input.inputSize, crop.x2 - crop.x1, crop.y2 - crop.y1)
    >= fullScale * KNIFE_MIN_CROP_GAIN);
  const needsFull = gains.length < crops.length;

  const limit = Math.min(input.maxRegions, KNIFE_MAX_REGIONS);
  if (needsFull) {
    const slots = limit - 1;
    if (slots <= 0 || !gains.length) return [full];
    return [full, ...rotate(gains, slots, input.rotation)];
  }
  const chosen = rotate(gains, limit, input.rotation);
  // A spare run goes to the whole frame, which still finds the large knives a
  // crop edge or the person box can cut.
  return chosen.length < limit ? [...chosen, full] : chosen;
}

function rotate(crops: readonly Box[], slots: number, rotation = 0): ScanRegion[] {
  if (crops.length <= slots) return crops.map(toRegion);
  const start = rotation % crops.length;
  return Array.from({ length: slots }, (_unused, index) => toRegion(crops[(start + index) % crops.length]));
}

/** How many regions fit in one scan on this machine.
 *
 * A scan's answer is thrown away once it is older than KNIFE_RESULT_MAX_AGE_MS
 * (1.5 s), so a scan must finish well inside that. Measured per run: 210-280 ms
 * on the development PC, 500-640 ms on the production Intel gen-12lp. */
export function knifeRegionBudget(perRunMs: number | null, budgetMs = 900): number {
  if (perRunMs === null || !Number.isFinite(perRunMs) || perRunMs <= 0) return 2;
  return Math.max(1, Math.min(KNIFE_MAX_REGIONS, Math.floor(budgetMs / perRunMs)));
}

/** Map a box found inside a region back to frame coordinates. */
export function regionBoxToFrame(
  box: Box,
  region: ScanRegion,
  sourceToFrame: number,
): Box {
  return {
    x1: (box.x1 + region.x) * sourceToFrame,
    y1: (box.y1 + region.y) * sourceToFrame,
    x2: (box.x2 + region.x) * sourceToFrame,
    y2: (box.y2 + region.y) * sourceToFrame,
  };
}

/** Every region's boxes in frame pixels, with a knife seen by two overlapping
 * crops counted once. */
export function decodeScan(
  outputs: readonly KnifeRegionOutput[],
  spec: ManifestEntry,
  sourceToFrame: number,
): Detection[] {
  const found: Detection[] = [];
  for (const output of outputs) {
    // The production decoder, in region pixels. A knife-specific one here is how
    // the worker would quietly stop agreeing with the rest of the system.
    const inRegion = decodeDetections({
      data: output.data,
      dims: output.dims,
      scale: output.scale,
      padX: output.padX,
      padY: output.padY,
      sourceWidth: output.region.width,
      sourceHeight: output.region.height,
    }, spec, 'knife');
    for (const item of inRegion) {
      found.push({ ...item, ...regionBoxToFrame(item, output.region, sourceToFrame) });
    }
  }
  return outputs.length > 1 ? nonMaxSuppression(found) : found;
}
