/**
 * Person tracker in the ByteTrack / BoT-SORT family, replacing the greedy-IoU
 * tracker (kept as `updateGreedyPersonTracker` for comparison).
 *
 * - Every track carries a constant-velocity Kalman filter per box coordinate
 *   (centre x, centre y, width, height), with noise proportional to the box
 *   height as in ByteTrack, scaled to the real time between frames (the
 *   dashboard runs at 1-10 fps, not the dataset's 30).
 * - Association compares detections with the *predicted* boxes, so two
 *   people walking past each other are not handed each other's ids just
 *   because their boxes overlap at the crossing frame.
 * - Assignment is optimal (Hungarian) rather than greedy.
 * - Two stages, as in ByteTrack: confident detections first against every
 *   track, then the weaker ones (often a half-hidden person in a crowd)
 *   against the tracks still unmatched, with a stricter overlap.
 * - A lost track keeps predicting for a short while; past `LOST_COAST_MS` it
 *   stops moving so a long gap cannot drag it across the frame.
 *
 * Long-term re-identification (someone leaving and coming back) is done by
 * appearance in lib/ai/person-identity.ts, not here.
 *
 * Same contract as before: `tracks` is index-aligned with the detections,
 * every detection gets an id, and a track's box is the detection's own box.
 */

import type { BoxMotion, PersonBox, PersonTrack, PersonTrackerState } from './person-tracker.ts';

const DEFAULT_TTL_MS = 2_000;
const BACKWARD_TOLERANCE_MS = 250;
/** Detections at or above this score are matched first. */
export const HIGH_SCORE = 0.5;
/** Minimum overlap with a predicted box, first stage / second stage. */
export const MATCH_IOU = 0.1;
export const LOW_MATCH_IOU = 0.3;
/** A lost track coasts on its velocity for this long, then stands still. */
export const LOST_COAST_MS = 1_000;
/** ByteTrack's noise weights are per frame at 30 fps. */
const FRAME_MS = 1000 / 30;
const STD_POSITION = 1 / 20;
const STD_VELOCITY = 1 / 160;

type Filter = readonly number[]; // [p, v, P00, P01, P11]

/** Tunables, for the MOT17 sweep (reports/person-reid-20261130.md); defaults are the shipped values. */
export type ByteTrackerOptions = Readonly<{ highScore: number; matchIou: number; lowMatchIou: number; coastMs: number }>;
const DEFAULTS: ByteTrackerOptions = { highScore: HIGH_SCORE, matchIou: MATCH_IOU, lowMatchIou: LOW_MATCH_IOU, coastMs: LOST_COAST_MS };

function initFilter(z: number, h: number): Filter {
  const sp = 2 * STD_POSITION * h, sv = 10 * STD_VELOCITY * h;
  return [z, 0, sp * sp, 0, sv * sv];
}

/** Predict `frames` (fractional) frames ahead. */
function predict([p, v, a, b, d]: Filter, frames: number, h: number, coast: boolean): Filter {
  const vel = coast ? v : 0;
  const sp = STD_POSITION * h, sv = STD_VELOCITY * h;
  // F = [[1,f],[0,1]]; P' = F P F^T + Q f
  const f = frames;
  return [p + vel * f, vel, a + 2 * f * b + f * f * d + sp * sp * f, b + f * d, d + sv * sv * f];
}

function correct([p, v, a, b, d]: Filter, z: number, h: number): Filter {
  const r = (STD_POSITION * h) ** 2;
  const s = a + r;
  const k0 = a / s, k1 = b / s;
  const y = z - p;
  return [p + k0 * y, v + k1 * y, (1 - k0) * a, (1 - k0) * b, d - k1 * b];
}

function centre(box: PersonBox) {
  return { cx: (box.x1 + box.x2) / 2, cy: (box.y1 + box.y2) / 2, w: box.x2 - box.x1, h: box.y2 - box.y1 };
}

function newMotion(box: PersonBox, at: number): BoxMotion {
  const c = centre(box);
  return { cx: initFilter(c.cx, c.h), cy: initFilter(c.cy, c.h), w: initFilter(c.w, c.h), h: initFilter(c.h, c.h), at };
}

function predictMotion(track: PersonTrack, now: number, coastMs: number): BoxMotion {
  const motion = track.motion ?? newMotion(track, track.lastSeenAt);
  const frames = Math.max(0, now - motion.at) / FRAME_MS;
  const h = Math.max(1, motion.h[0]);
  const coast = now - track.lastSeenAt <= coastMs;
  return {
    cx: predict(motion.cx, frames, h, coast), cy: predict(motion.cy, frames, h, coast),
    w: predict(motion.w, frames, h, coast), h: predict(motion.h, frames, h, coast), at: now,
  };
}

function correctMotion(motion: BoxMotion, box: PersonBox): BoxMotion {
  const c = centre(box);
  const h = Math.max(1, motion.h[0]);
  return { cx: correct(motion.cx, c.cx, h), cy: correct(motion.cy, c.cy, h), w: correct(motion.w, c.w, h), h: correct(motion.h, c.h, h), at: motion.at };
}

function motionBox(motion: BoxMotion): PersonBox {
  const cx = motion.cx[0], cy = motion.cy[0], w = Math.max(1, motion.w[0]), h = Math.max(1, motion.h[0]);
  return { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2, score: 1 };
}

export function iou(a: PersonBox, b: PersonBox): number {
  const area = (box: PersonBox) => Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
  const inter = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return inter / Math.max(1e-6, area(a) + area(b) - inter);
}

/** Minimum-cost assignment of rows to columns (Hungarian, O(n^2 m)). Returns
 * the column of each row, or -1. Costs >= `forbidden` are never assigned. */
export function hungarian(cost: readonly (readonly number[])[], forbidden = 1e9): number[] {
  const rows = cost.length;
  const cols = rows ? cost[0].length : 0;
  if (!rows || !cols) return new Array(rows).fill(-1);
  const transpose = rows > cols;
  const n = transpose ? cols : rows, m = transpose ? rows : cols;
  const at = (i: number, j: number) => (transpose ? cost[j][i] : cost[i][j]);
  const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0), p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(Infinity);
    const used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j += 1) {
        if (used[j]) continue;
        const cur = at(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j += 1) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const result = new Array(rows).fill(-1);
  for (let j = 1; j <= m; j += 1) {
    if (!p[j]) continue;
    const [r, c] = transpose ? [j - 1, p[j] - 1] : [p[j] - 1, j - 1];
    if (cost[r][c] < forbidden) result[r] = c;
  }
  return result;
}

/** Match `detIdx` detections to `trackIdx` tracks by predicted-box IoU >= gate. */
function associate(
  predicted: readonly PersonBox[], detections: readonly PersonBox[], trackIdx: readonly number[], detIdx: readonly number[], gate: number,
): Array<[number, number]> {
  if (!trackIdx.length || !detIdx.length) return [];
  const FORBIDDEN = 1e6;
  const cost = trackIdx.map((t) => detIdx.map((d) => {
    const overlap = iou(predicted[t], detections[d]);
    return overlap >= gate ? 1 - overlap : FORBIDDEN;
  }));
  const assignment = hungarian(cost, FORBIDDEN);
  return assignment.flatMap((column, row) => (column >= 0 ? [[trackIdx[row], detIdx[column]] as [number, number]] : []));
}

export function updateByteTracker(
  previous: PersonTrackerState,
  detections: readonly PersonBox[],
  observedAt: number,
  trackTtlMs = DEFAULT_TTL_MS,
  tuning: Partial<ByteTrackerOptions> = {},
): PersonTrackerState {
  const { highScore, matchIou, lowMatchIou, coastMs } = { ...DEFAULTS, ...tuning };
  const regression = previous.lastUpdatedAt === null ? 0 : previous.lastUpdatedAt - observedAt;
  const clockReset = regression > BACKWARD_TOLERANCE_MS;
  const now = clockReset ? observedAt : Math.max(observedAt, previous.lastUpdatedAt ?? observedAt);
  const candidates = clockReset ? [] : [...previous.tracks, ...previous.lost].filter((track) => now - track.lastSeenAt <= trackTtlMs);
  const visibleBefore = new Set(previous.tracks.map((track) => track.trackId));
  const motions = candidates.map((track) => predictMotion(track, now, coastMs));
  const predicted = motions.map(motionBox);

  const matchedTrack = new Map<number, number>(); // detection -> candidate
  const freeTracks = () => candidates.map((_, i) => i).filter((i) => ![...matchedTrack.values()].includes(i));
  const high = detections.map((_, i) => i).filter((i) => detections[i].score >= highScore);
  for (const [t, d] of associate(predicted, detections, candidates.map((_, i) => i), high, matchIou)) matchedTrack.set(d, t);
  // Second stage: weaker boxes, only to tracks that were visible a frame ago, stricter overlap.
  const low = detections.map((_, i) => i).filter((i) => !matchedTrack.has(i) && detections[i].score < highScore);
  const recent = freeTracks().filter((i) => visibleBefore.has(candidates[i].trackId));
  for (const [t, d] of associate(predicted, detections, recent, low, lowMatchIou)) matchedTrack.set(d, t);
  // Third: anything left (a confident box that lost to nobody, a weak box near a lost track).
  const rest = detections.map((_, i) => i).filter((i) => !matchedTrack.has(i));
  for (const [t, d] of associate(predicted, detections, freeTracks(), rest, lowMatchIou)) matchedTrack.set(d, t);

  let nextTrackId = previous.nextTrackId;
  const tracks: PersonTrack[] = detections.map((detection, index) => {
    const t = matchedTrack.get(index);
    if (t === undefined) {
      return { ...detection, trackId: nextTrackId++, firstSeenAt: now, lastSeenAt: now, observations: 1, motion: newMotion(detection, now) };
    }
    const track = candidates[t];
    return {
      ...detection, trackId: track.trackId, firstSeenAt: track.firstSeenAt, lastSeenAt: now,
      observations: track.observations + 1, motion: correctMotion(motions[t], detection),
    };
  });
  const used = new Set(matchedTrack.values());
  const lost = candidates.flatMap((track, i) => (used.has(i) ? [] : [{ ...track, motion: motions[i] }]));
  return { tracks, lost, nextTrackId, lastUpdatedAt: now };
}
