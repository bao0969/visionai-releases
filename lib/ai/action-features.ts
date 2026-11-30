/**
 * Window features for the action shadow: a line-for-line port of
 * training/pose_action_features.py.
 *
 * A window is every pose sample of a person in the last ACTION_WINDOW_S
 * seconds, with the other person nearest to them in the second slot. Samples
 * are irregular (the pose worker runs every 0.33-0.6 s and backs off when
 * slow), so everything that moves is measured per second of real time. Joints
 * are in body units: relative to the hip centre and divided by the torso
 * length. tests/fixtures/action-shadow-parity.json holds skeletons with the
 * features Python computed from them; lib/ai/action-features.test.ts keeps the
 * two equal, so a change on either side fails a suite.
 */

export const ACTION_WINDOW_S = 3.0;
export const ACTION_STRIDE_S = 0.5;
export const ACTION_MIN_SAMPLES = 4;
export const ACTION_MIN_SPAN_S = 1.0;
const VISIBLE = 0.3;
const JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const LIMBS = [13, 14, 15, 16, 25, 26, 27, 28];
const EXTREMITIES = [15, 16, 27, 28];
const TARGETS = [0, 11, 12, 23, 24];
const L_SH = 11;
const R_SH = 12;
const L_HIP = 23;
const R_HIP = 24;

export const ACTION_PERSON_FEATURES = 2 * 2 * JOINTS.length + 2 * JOINTS.length + 2 * LIMBS.length + 5 + 4 + 5 + 2 + 1;
const PAIR_FEATURES = 8;
export const ACTION_FEATURES = 2 * ACTION_PERSON_FEATURES + PAIR_FEATURES;

/** 33 MediaPipe joints, each [x, y, visibility] in frame pixels. */
export type ActionSkeleton = ReadonlyArray<readonly [number, number, number]>;
/** One pose sample: the two slots, null where that person has no pose. */
export type ActionSample = Readonly<{ t: number; slots: readonly [ActionSkeleton | null, ActionSkeleton | null] }>;

type Point = [number, number];
type Track = { xy: Point[][]; vis: number[][]; valid: boolean[]; hip: Point[]; shoulder: Point[]; scale: number };

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const max = (values: readonly number[]) => values.reduce((best, value) => (value > best ? value : best), -Infinity);
const min = (values: readonly number[]) => values.reduce((best, value) => (value < best ? value : best), Infinity);
const norm = (x: number, y: number) => Math.sqrt(x * x + y * y);
const std = (values: readonly number[]) => {
  const m = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - m) ** 2)));
};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** numpy.interp: linear in `t`, edges held. `xs` must be increasing. */
function interp(at: number, xs: readonly number[], ys: readonly number[]): number {
  if (at <= xs[0]) return ys[0];
  if (at >= xs[xs.length - 1]) return ys[ys.length - 1];
  let i = 1;
  while (xs[i] < at) i += 1;
  if (xs[i] === at) return ys[i];
  const share = (at - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + share * (ys[i] - ys[i - 1]);
}

/** Per-second change between consecutive samples; one zero for a single sample. */
function rate(values: readonly number[], dt: readonly number[]): number[] {
  if (values.length < 2) return [0];
  return dt.map((step, i) => (values[i + 1] - values[i]) / step);
}

function pointRateNorms(points: readonly Point[], dt: readonly number[]): number[] {
  if (points.length < 2) return [0];
  return dt.map((step, i) => norm((points[i + 1][0] - points[i][0]) / step, (points[i + 1][1] - points[i][1]) / step));
}

function anchorsValid(skeleton: ActionSkeleton): boolean {
  return (skeleton[L_SH][2] >= VISIBLE && skeleton[R_SH][2] >= VISIBLE)
    || (skeleton[L_HIP][2] >= VISIBLE && skeleton[R_HIP][2] >= VISIBLE);
}

const midpoint = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function personTrack(samples: readonly ActionSample[], slot: 0 | 1): Track | null {
  const t = samples.map((sample) => sample.t);
  const valid = samples.map((sample) => sample.slots[slot] !== null && anchorsValid(sample.slots[slot]!));
  const count = valid.filter(Boolean).length;
  if (count < ACTION_MIN_SAMPLES || 2 * count < valid.length) return null;
  const known = valid.flatMap((ok, i) => (ok ? [i] : []));
  const knownT = known.map((i) => t[i]);
  const xy: Point[][] = samples.map(() => []);
  for (let joint = 0; joint < 33; joint += 1) {
    for (const axis of [0, 1] as const) {
      const ys = known.map((i) => samples[i].slots[slot]![joint][axis]);
      samples.forEach((_sample, i) => {
        if (!xy[i][joint]) xy[i][joint] = [0, 0];
        xy[i][joint][axis] = valid[i] ? samples[i].slots[slot]![joint][axis] : interp(t[i], knownT, ys);
      });
    }
  }
  const vis = samples.map((sample, i) => Array.from({ length: 33 }, (_x, joint) =>
    (valid[i] ? sample.slots[slot]![joint][2] : 0)));
  const shoulder = xy.map((joints) => midpoint(joints[L_SH], joints[R_SH]));
  const hip = xy.map((joints) => midpoint(joints[L_HIP], joints[R_HIP]));
  const torso = known.map((i) => norm(shoulder[i][0] - hip[i][0], shoulder[i][1] - hip[i][1]));
  const height = known.map((i) => max(JOINTS.map((j) => xy[i][j][1])) - min(JOINTS.map((j) => xy[i][j][1])));
  // A torso seen end-on is short; the body height keeps the scale sane.
  const scale = Math.max(median(torso), median(height) / 3, 1);
  return { xy, vis, valid, hip, shoulder, scale };
}

function limbRelative(track: Track, joint: number): Point[] {
  return track.xy.map((joints, i) => [(joints[joint][0] - track.hip[i][0]) / track.scale,
    (joints[joint][1] - track.hip[i][1]) / track.scale]);
}

/** Mean limb speed relative to the hips: who of the two is doing something. */
function activity(track: Track, dt: readonly number[]): number {
  return mean(LIMBS.flatMap((joint) => pointRateNorms(limbRelative(track, joint), dt)));
}

function personFeatures(track: Track | null, dt: readonly number[]): number[] {
  if (!track) return new Array(ACTION_PERSON_FEATURES).fill(0);
  const { xy, hip, scale } = track;
  const n = xy.length;
  const bodyMean: number[] = [];
  const bodyStd: number[] = [];
  for (const joint of JOINTS) {
    for (const axis of [0, 1] as const) {
      const series = xy.map((joints, i) => (joints[joint][axis] - hip[i][axis]) / scale);
      bodyMean.push(mean(series));
      bodyStd.push(std(series));
    }
  }
  const speed = JOINTS.map((joint) => pointRateNorms(xy.map((joints) => [joints[joint][0] / scale, joints[joint][1] / scale]), dt));
  const limbSpeed = LIMBS.map((joint) => pointRateNorms(limbRelative(track, joint), dt));
  const tilt = track.shoulder.map((shoulder, i) => {
    const up: Point = [shoulder[0] - hip[i][0], shoulder[1] - hip[i][1]];
    const cosine = Math.min(1, Math.max(-1, -up[1] / Math.max(norm(up[0], up[1]), 1e-6)));
    return Math.acos(cosine) / (Math.PI / 2);
  });
  const tiltRate = rate(tilt, dt).map(Math.abs);
  const hipRel = hip.map((point): Point => [(point[0] - hip[0][0]) / scale, (point[1] - hip[0][1]) / scale]);
  const hipSpeedY = rate(hipRel.map((point) => point[1]), dt);
  const hipSpeedX = rate(hipRel.map((point) => point[0]), dt);
  const width = xy.map((joints) => Math.max(max(JOINTS.map((j) => joints[j][0])) - min(JOINTS.map((j) => joints[j][0])), 1e-6));
  const height = xy.map((joints) => max(JOINTS.map((j) => joints[j][1])) - min(JOINTS.map((j) => joints[j][1])));
  const aspect = height.map((h, i) => Math.log(Math.max(h, 1e-6) / width[i]));
  return [
    ...bodyMean, ...bodyStd,
    ...speed.map(mean), ...speed.map(max),
    ...limbSpeed.map(mean), ...limbSpeed.map(max),
    mean(tilt), min(tilt), max(tilt), tilt[n - 1] - tilt[0], max(tiltRate),
    hipRel[n - 1][1], max(hipRel.map((point) => point[1])), max(hipSpeedY), mean(hipSpeedX.map(Math.abs)),
    mean(aspect), min(aspect), max(aspect), aspect[n - 1] - aspect[0], mean(height.map((h) => h / scale)),
    mean(track.vis.flatMap((row) => JOINTS.map((j) => row[j]))), mean(track.valid.map(Number)),
    1,
  ];
}

function reachSeries(actor: Track, other: Track, scale: number): number[] {
  return actor.xy.map((joints, i) => {
    let best = Infinity;
    for (const end of EXTREMITIES) {
      for (const target of TARGETS) {
        const d = norm(joints[end][0] - other.xy[i][target][0], joints[end][1] - other.xy[i][target][1]);
        if (d < best) best = d;
      }
    }
    return best / scale;
  });
}

function pairFeatures(a: Track | null, b: Track | null, dt: readonly number[]): number[] {
  if (!a || !b) return new Array(PAIR_FEATURES).fill(0);
  const scale = (a.scale + b.scale) / 2;
  const centre = a.hip.map((point, i) => norm(point[0] - b.hip[i][0], point[1] - b.hip[i][1]) / scale);
  const closing = rate(centre, dt).map((value) => -value);
  const one = reachSeries(a, b, scale);
  const two = reachSeries(b, a, scale);
  const reach = one.map((value, i) => Math.min(value, two[i]));
  const reachClosing = rate(reach, dt).map((value) => -value);
  return [mean(centre), min(centre), centre[centre.length - 1] - centre[0], max(closing),
    min(reach), mean(reach), max(reachClosing), 1];
}

/** Features of one window, or null when nobody is usable or the samples span
 * under ACTION_MIN_SPAN_S. Samples must be in increasing time order. */
export function actionWindowFeatures(samples: readonly ActionSample[]): number[] | null {
  const n = samples.length;
  if (n < ACTION_MIN_SAMPLES || samples[n - 1].t - samples[0].t < ACTION_MIN_SPAN_S) return null;
  const dt = samples.slice(1).map((sample, i) => Math.max(sample.t - samples[i].t, 1e-3));
  const tracks = ([0, 1] as const).map((slot) => personTrack(samples, slot)).filter((track): track is Track => track !== null);
  // Stable, like Python's sorted(..., reverse=True): equal activity keeps slot order.
  const people = tracks.map((track) => ({ track, activity: activity(track, dt) }))
    .sort((x, y) => (y.activity > x.activity ? 1 : y.activity < x.activity ? -1 : 0))
    .map(({ track }) => track);
  if (!people.length) return null;
  const [first, second = null] = people;
  return [...personFeatures(first, dt), ...personFeatures(second, dt), ...pairFeatures(first, second, dt)];
}

/**
 * Features v2 (models with schema visionai.action_model.v2): the v1 vector above,
 * unchanged, followed by a fall block that describes the window's recent vertical
 * motion of one person and tolerates missing poses. v1 drops a person usable in
 * under half of the window's samples, which is exactly what happens once a fallen
 * person stops being detected; v2 keeps the window when the block has at least
 * FALL_MIN_VALID usable samples. The block of the slot with the larger 1 s drop is
 * used. Port of E:\du-an\training\pose_action_features_v2.py; parity is checked by
 * tests/fixtures/action-features-v2-parity.json.
 */
export const ACTION_FALL_FEATURES = 18;
export const ACTION_FEATURES_V2 = ACTION_FEATURES + ACTION_FALL_FEATURES;
const FALL_MIN_VALID = 3;
const NOSE = 0;

function fallSlotBlock(samples: readonly ActionSample[], slot: 0 | 1): number[] | null {
  const valid = samples.map((sample) => sample.slots[slot] !== null && anchorsValid(sample.slots[slot]!));
  const known = valid.flatMap((ok, i) => (ok ? [i] : []));
  if (known.length < FALL_MIN_VALID) return null;
  const k = known.map((i) => samples[i].slots[slot]!);
  const tv = known.map((i) => samples[i].t);
  const sh = k.map((s): Point => [(s[L_SH][0] + s[R_SH][0]) / 2, (s[L_SH][1] + s[R_SH][1]) / 2]);
  const hp = k.map((s): Point => [(s[L_HIP][0] + s[R_HIP][0]) / 2, (s[L_HIP][1] + s[R_HIP][1]) / 2]);
  const torso = sh.map((p, i) => norm(p[0] - hp[i][0], p[1] - hp[i][1]));
  const height = k.map((s) => max(JOINTS.map((j) => s[j][1])) - min(JOINTS.map((j) => s[j][1])));
  const width = k.map((s) => Math.max(max(JOINTS.map((j) => s[j][0])) - min(JOINTS.map((j) => s[j][0])), 1e-6));
  // Standing torso: the long end of what was seen, so a foreshortened lying torso does not shrink the unit.
  const scale = Math.max(max(torso), max(height) / 3, 1);
  const c = sh.map((p, i) => (p[1] + hp[i][1]) / 2 / scale);
  const cx = sh.map((p, i) => (p[0] + hp[i][0]) / 2 / scale);
  const tilt = sh.map((p, i) => {
    const ux = p[0] - hp[i][0], uy = p[1] - hp[i][1];
    return Math.acos(Math.min(1, Math.max(-1, -uy / Math.max(norm(ux, uy), 1e-6)))) / (Math.PI / 2);
  });
  const aspect = height.map((h, i) => Math.log(Math.max(h, 1e-6) / width[i]));
  const nose = k.map((s, i) => (s[NOSE][2] >= VISIBLE ? s[NOSE][1] / scale : c[i]));
  const n = tv.length;
  let best = 0, bestEnd = tv[n - 1], bestRate = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const span = tv[j] - tv[i];
      if (span > 1.0 + 1e-9) break;
      const d = c[j] - c[i];
      if (d > best) { best = d; bestEnd = tv[j]; }
      if (span > 0.05) bestRate = Math.max(bestRate, d / span);
    }
  }
  const end = samples[samples.length - 1].t;
  const last = tv[n - 1];
  const refs = c.filter((_v, i) => tv[i] >= last - 1.5 && tv[i] <= last - 0.4);
  const ref = refs.length ? min(refs) : c[0];
  const lastSecond = valid.filter((_v, i) => samples[i].t >= end - 1.0);
  const tiltRate = n > 1 ? tilt.slice(1).map((v, i) => Math.abs((v - tilt[i]) / Math.max(tv[i + 1] - tv[i], 1e-3))) : [0];
  return [
    best, bestRate, c[n - 1] - min(c), c[n - 1] - ref, nose[n - 1] - min(nose),
    tilt[n - 1], tilt[n - 1] - min(tilt), max(tiltRate),
    aspect[n - 1], aspect[n - 1] - max(aspect),
    Math.abs(cx[n - 1] - cx[0]),
    mean(valid.map(Number)), lastSecond.length ? mean(lastSecond.map(Number)) : 0,
    end - last, end - bestEnd,
    n / 10, valid[valid.length - 1] ? 1 : 0, 1,
  ];
}

/** v2 window features: v1 (zeros when nobody passes v1's checks) + the fall block
 * (zeros when no slot has FALL_MIN_VALID usable samples); null when both are absent. */
export function actionWindowFeaturesV2(samples: readonly ActionSample[]): number[] | null {
  const n = samples.length;
  if (n < ACTION_MIN_SAMPLES || samples[n - 1].t - samples[0].t < ACTION_MIN_SPAN_S) return null;
  const base = actionWindowFeatures(samples);
  let fall: number[] | null = null;
  for (const slot of [0, 1] as const) {
    const block = fallSlotBlock(samples, slot);
    if (block && (!fall || block[0] > fall[0])) fall = block;
  }
  if (!base && !fall) return null;
  return [...(base ?? new Array(ACTION_FEATURES).fill(0)), ...(fall ?? new Array(ACTION_FALL_FEATURES).fill(0))];
}
