/**
 * Fall candidate v2 (skeleton + detector person box) and its bed veto, ported
 * from training/fall_box_candidate.py and
 * training/experiments/fall_lying_20261126/raised_veto.py for a later
 * integration by the desktop/web runtime.
 *
 * RESEARCH ONLY: nothing in the app imports this module, and the model it reads
 * (reports/fall-box-20261126/model-trees.json) is not shipped under public/.
 * Clean-test results and limits: reports/fall-box-20261126.md,
 * reports/fall-lying-20261126.md and the clean-test report that follows them.
 *
 * Input per pose sample (~3 Hz, the browser's pose cadence): the two skeleton
 * slots the action shadow already keeps, plus the COCO detector's person boxes
 * at that moment ([x1, y1, x2, y2, score], source pixels; score < 0 = padding).
 * lib/ai/fall-box-candidate.test.ts checks every step against Python on the
 * same samples (tests/fixtures/fall-box-parity.json).
 */

import { ACTION_FEATURES, actionWindowFeatures, type ActionSample, type ActionSkeleton } from './action-features.ts';

export const FALL_BOX_WINDOW_S = 3.0;
export const FALL_BOX_STRIDE_S = 0.5;
export const FALL_BOX_LOOKBACK_S = 6.0;
export const FALL_BOX_FEATURES = 14;
export const FALL_DESCENT_REF_S = 10.0;
export const FALL_DESCENT_FEATURES = 10;

export type DetectorBox = readonly [number, number, number, number, number];
export type Box = readonly [number, number, number, number];
export type FallBoxSample = Readonly<{ t: number; slots: readonly [ActionSkeleton | null, ActionSkeleton | null]; boxes: readonly DetectorBox[] }>;

type Node = readonly [feature: number, threshold: number, missingLeft: boolean, left: number, right: number, leaf: boolean, value: number];
export type FallBoxModel = Readonly<{
  baseline: number; trees: readonly (readonly Node[])[]; features: number; threshold: number;
  veto: Readonly<{ threshold: number; veto_floor_gap_min: number; veto_bottom_rise_min: number; carry_s: number }>;
}>;

export function parseFallBoxModel(json: unknown): FallBoxModel {
  const m = json as FallBoxModel & { format?: string };
  if (!m || m.format !== 'hgb-binary-v1' || !Array.isArray(m.trees) || m.features !== ACTION_FEATURES + 1 + FALL_BOX_FEATURES) {
    throw new Error('Không phải model ứng viên ngã v2.');
  }
  return m;
}

/** P(fall) of one window's feature vector: sigmoid(baseline + leaves). */
export function predictFallBox(model: FallBoxModel, x: readonly number[]): number {
  let raw = model.baseline;
  for (const tree of model.trees) {
    let i = 0;
    while (!tree[i][5]) {
      const [feature, threshold, missingLeft, left, right] = tree[i];
      const v = x[feature];
      i = Number.isNaN(v) ? (missingLeft ? left : right) : v <= threshold ? left : right;
    }
    raw += tree[i][6];
  }
  return 1 / (1 + Math.exp(-raw));
}

/** [lo, hi) sample ranges of the sliding windows (pose_action_features.window_spans). */
export function fallWindowSpans(t: readonly number[]): Array<readonly [number, number]> {
  if (!t.length) return [];
  const last = t[t.length - 1];
  const ends: number[] = [];
  let end = Math.min(t[0] + FALL_BOX_WINDOW_S, last);
  while (end < last - 1e-9) { ends.push(end); end += FALL_BOX_STRIDE_S; }
  ends.push(last);
  const countAtMost = (x: number) => { let n = 0; while (n < t.length && t[n] <= x) n += 1; return n; };
  const spans: Array<readonly [number, number]> = [];
  for (const e of ends) {
    const lo = countAtMost(e - FALL_BOX_WINDOW_S + 1e-9);
    const hi = countAtMost(e + 1e-9);
    const prev = spans[spans.length - 1];
    if (hi > lo && (!prev || prev[0] !== lo || prev[1] !== hi)) spans.push([lo, hi]);
  }
  return spans;
}

function iou(a: Box, b: Box): number {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter);
}

function bestOverlap(target: Box, candidates: readonly Box[]): [number, Box] {
  let best: [number, Box] = [iou(target, candidates[0]), candidates[0]];
  for (const c of candidates.slice(1)) { const s = iou(target, c); if (s > best[0]) best = [s, c]; }
  return best;
}

/** The detector box of one person slot per sample: the one overlapping the
 * skeleton best (IoU >= 0.1), else the one overlapping the previous box best
 * (>= 0.3); null when none. */
export function assignPersonBoxes(samples: readonly FallBoxSample[], slot: 0 | 1): Array<Box | null> {
  const out: Array<Box | null> = [];
  let prev: Box | null = null;
  for (const sample of samples) {
    const candidates = sample.boxes.filter((b) => b[4] >= 0).map((b) => [b[0], b[1], b[2], b[3]] as const);
    if (!candidates.length) { out.push(null); continue; }
    let best: Box | null = null;
    const skeleton = sample.slots[slot];
    if (skeleton) {
      const visible = skeleton.filter((joint) => joint[2] >= 0.3);
      if (visible.length >= 4) {
        const xs = visible.map((j) => j[0]), ys = visible.map((j) => j[1]);
        const [score, box] = bestOverlap([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], candidates);
        if (score >= 0.1) best = box;
      }
    }
    if (!best && prev) {
      const [score, box] = bestOverlap(prev, candidates);
      if (score >= 0.3) best = box;
    }
    out.push(best);
    if (best) prev = best;
  }
  return out;
}

/** The 14 person-box features of window [lo, hi) with up to 6 s of earlier boxes. */
export function boxWindowFeatures(t: readonly number[], bx: readonly (Box | null)[], lo: number, hi: number): number[] {
  const endT = t[hi - 1];
  const look: number[] = [];
  for (let i = 0; i < hi; i += 1) if (t[i] > endT - FALL_BOX_LOOKBACK_S && bx[i]) look.push(i);
  const win: number[] = [];
  for (let i = lo; i < hi; i += 1) if (bx[i]) win.push(i);
  if (win.length < 2 || !look.length) return new Array(FALL_BOX_FEATURES).fill(0);
  const h = (i: number) => bx[i]![3] - bx[i]![1];
  const w = (i: number) => Math.max(bx[i]![2] - bx[i]![0], 1);
  const hmax = Math.max(Math.max(...look.map(h)), 1);
  const wmax = Math.max(Math.max(...look.map(w)), 1);
  const asp = (i: number) => Math.log(Math.max(h(i), 1) / w(i));
  const last = win[win.length - 1];
  let top = 0, bottom = 0, centre = 0, speed = 0;
  for (const a of look) {
    for (const b of look) {
      const dt = t[b] - t[a];
      if (dt > 0 && dt <= 1.5 && b >= lo) {
        const A = bx[a]!, B = bx[b]!;
        const td = (B[1] - A[1]) / hmax;
        top = Math.max(top, td);
        speed = Math.max(speed, td / dt);
        bottom = Math.max(bottom, (B[3] - A[3]) / hmax);
        centre = Math.max(centre, ((B[1] + B[3]) - (A[1] + A[3])) / 2 / hmax);
      }
    }
  }
  return [
    asp(last), Math.min(...win.map(asp)), asp(last) - asp(look[0]), Math.max(...look.map(asp)) - asp(last),
    h(last) / hmax, Math.min(...win.map(h)) / hmax, w(last) / wmax,
    top, bottom, centre, Math.min(speed, 5), win.length / Math.max(1, hi - lo), t[last] - t[look[0]], 1,
  ];
}

/** Where the body went relative to the person standing in the last 10 s
 * (lying_exp.descent_features): [floorGap, bottomRise, descentS, wentDown,
 * plateauShare, widthGrowth, heightNow, lowShare, sinceRef, has]. */
export function descentFeatures(t: readonly number[], bx: readonly (Box | null)[], hi: number): number[] {
  const endT = t[hi - 1];
  const idx: number[] = [];
  for (let i = 0; i < hi; i += 1) if (t[i] > endT - FALL_DESCENT_REF_S && bx[i]) idx.push(i);
  if (idx.length < 2 || !bx[hi - 1]) return new Array(FALL_DESCENT_FEATURES).fill(0);
  const h = (i: number) => bx[i]![3] - bx[i]![1];
  let ref = idx[0];
  for (const i of idx) if (h(i) > h(ref)) ref = i;
  const refH = Math.max(h(ref), 1);
  const now = hi - 1;
  const floorGap = (bx[ref]![3] - bx[now]![1]) / refH;
  const bottomRise = (bx[ref]![3] - bx[now]![3]) / refH;
  const after = idx.filter((i) => i >= ref);
  const up = after.filter((i) => h(i) >= 0.8 * refH);
  const lastUp = up.length ? up[up.length - 1] : ref;
  const down = after.filter((i) => i > lastUp && h(i) <= 0.5 * refH);
  let descent = FALL_DESCENT_REF_S, plateauShare = 0;
  if (down.length) {
    descent = t[down[0]] - t[lastUp];
    const span = after.filter((i) => lastUp <= i && i <= down[0]);
    let plateau = 0;
    for (let k = 0; k + 1 < span.length; k += 1) {
      const a = span[k], b = span[k + 1];
      if (Math.abs(h(b) - h(a)) / refH < 0.06 && h(a) < 0.8 * refH) plateau += t[b] - t[a];
    }
    plateauShare = plateau / Math.max(descent, 1e-6);
  }
  const width = (i: number) => bx[i]![2] - bx[i]![0];
  const lowShare = after.filter((i) => h(i) <= 0.5 * refH).length / Math.max(1, after.length);
  return [floorGap, bottomRise, Math.min(descent, FALL_DESCENT_REF_S), down.length ? 1 : 0, plateauShare,
    width(now) / Math.max(width(ref), 1), h(now) / refH, lowShare, t[now] - t[ref], 1];
}

export type FallWindowScore = Readonly<{ end: number; slot: 0 | 1; p: number; floorGap: number; bottomRise: number; hasBox: boolean }>;

/** Every scored window and person slot of a sample sequence, in time order. */
export function scoreFallWindows(model: FallBoxModel, samples: readonly FallBoxSample[]): FallWindowScore[] {
  const t = samples.map((s) => s.t);
  const slots = ([0, 1] as const).map((slot) => assignPersonBoxes(samples, slot));
  const rows: Array<{ end: number; slot: 0 | 1; p: number; gap: number; rise: number; has: boolean }> = [];
  for (const [lo, hi] of fallWindowSpans(t)) {
    const actionSamples: ActionSample[] = samples.slice(lo, hi).map((s) => ({ t: s.t, slots: s.slots }));
    const base = actionWindowFeatures(actionSamples);
    for (const slot of [0, 1] as const) {
      const bf = boxWindowFeatures(t, slots[slot], lo, hi);
      if (!base && bf[FALL_BOX_FEATURES - 1] === 0) continue;
      const x = [...(base ?? new Array(ACTION_FEATURES).fill(0)), base ? 1 : 0, ...bf];
      const d = descentFeatures(t, slots[slot], hi);
      rows.push({ end: t[hi - 1], slot, p: predictFallBox(model, x), gap: d[0], rise: d[1], has: d[FALL_DESCENT_FEATURES - 1] === 1 });
    }
  }
  // A person the detector lost keeps their last floor gap / bottom rise for carry_s (raised_veto.carried).
  const last = new Map<number, { gap: number; rise: number; end: number }>();
  return rows.map((row) => {
    if (row.has) {
      last.set(row.slot, { gap: row.gap, rise: row.rise, end: row.end });
      return { end: row.end, slot: row.slot, p: row.p, floorGap: row.gap, bottomRise: row.rise, hasBox: true };
    }
    const kept = last.get(row.slot);
    if (kept && row.end - kept.end <= model.veto.carry_s) {
      return { end: row.end, slot: row.slot, p: row.p, floorGap: kept.gap, bottomRise: kept.rise, hasBox: true };
    }
    return { end: row.end, slot: row.slot, p: row.p, floorGap: 0, bottomRise: 0, hasBox: false };
  });
}

/** Time of the first fall event, or null. `withBedVeto` uses the veto lock
 * (re-locked threshold, no event while lying on a raised surface). */
export function firstFallEvent(model: FallBoxModel, rows: readonly FallWindowScore[], withBedVeto: boolean): number | null {
  const threshold = withBedVeto ? model.veto.threshold : model.threshold;
  let first: number | null = null;
  for (const row of rows) {
    const raised = withBedVeto && row.hasBox && row.floorGap >= model.veto.veto_floor_gap_min && row.bottomRise >= model.veto.veto_bottom_rise_min;
    if (row.p > threshold && !raised && (first === null || row.end < first)) first = row.end;
  }
  return first;
}
