import type { ActionSample, ActionSkeleton } from './action-features.ts';

export type ActionMotionEvidence = Readonly<{ fallTransition: boolean; runningMotion: boolean }>;
const good = (pose: ActionSkeleton, joints: readonly number[]) => joints.every((j) => pose[j]?.[2] >= 0.3);
const centre = (pose: ActionSkeleton, a: number, b: number) => [
  (pose[a][0] + pose[b][0]) / 2, (pose[a][1] + pose[b][1]) / 2,
] as const;
const mean = (xs: readonly number[]) => xs.reduce((sum, n) => sum + n, 0) / xs.length;

/** Rapid posture change (2026-11-25, chosen on validation only, see
 * reports/fall-transition-20261125.md): torso rotation towards horizontal or a
 * hip drop relative to the visible body size, within one second. */
export const FALL_RAPID_WINDOW_S = 1;
export const FALL_RAPID_ROTATION_DEG = 40;
export const FALL_RAPID_DROP = 0.3;
const BODY_JOINTS = [0, 11, 12, 23, 24, 25, 26, 27, 28];

/** Degrees from upright: 0 standing, 90 horizontal, 180 upside down (image y grows down). */
function torsoTiltDeg(sample: Readonly<{ hip: readonly number[]; shoulder: readonly number[]; scale: number }>): number {
  const cos = -(sample.shoulder[1] - sample.hip[1]) / Math.max(1e-6, sample.scale);
  return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
}

/** Larger side of the visible joints' box, in pixels; the scale that survives a person turning or lying. */
function bodyExtent(pose: ActionSkeleton): number {
  const joints = BODY_JOINTS.filter((j) => pose[j]?.[2] >= 0.3);
  const xs = joints.map((j) => pose[j][0]), ys = joints.map((j) => pose[j][1]);
  return Math.max(1, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

function visibleTorso(samples: readonly ActionSample[]) {
  return samples.flatMap((sample) => {
    const pose = sample.slots[0];
    if (!pose || !good(pose, [11, 12, 23, 24])) return [];
    const hip = centre(pose, 23, 24);
    const shoulder = centre(pose, 11, 12);
    return [{ t: sample.t, pose, hip, shoulder, scale: Math.hypot(hip[0] - shoulder[0], hip[1] - shoulder[1]) }];
  });
}

/** Use an observed descent between visible poses when sampling skips the middle of a fall. */
export function sampledFallTransition(samples: readonly ActionSample[]): boolean {
  const visible = visibleTorso(samples);
  if (visible.length < 3) return false;
  const last = visible.at(-1)!;
  const scale = Math.max(1, mean(visible.map(sample => sample.scale)));
  const horizontal = Math.abs(last.hip[0] - last.shoulder[0]) >= 0.58 * Math.abs(last.hip[1] - last.shoulder[1]);
  const lowHips = good(last.pose, [27, 28])
    && Math.abs(centre(last.pose, 27, 28)[1] - last.hip[1]) < 0.55 * scale;
  if (!horizontal && !lowHips) return false;
  return visible.some((start, index) => visible.slice(index + 1).some(end => {
    const dt = end.t - start.t;
    const drop = (end.hip[1] - start.hip[1]) / scale;
    const beganUpright = start.hip[1] - start.shoulder[1] >= 0.45 * scale;
    return beganUpright && dt > 0 && dt <= 1.35 && drop >= 0.40 && drop / dt >= 0.55
      && last.hip[1] - start.hip[1] >= 0.3 * scale;
  }));
}

/** Check a change of posture across the window, including falls towards the camera. */
export function fallTrajectory(samples: readonly ActionSample[]): boolean {
  const visible = visibleTorso(samples);
  if (visible.length < 3) return false;
  const current = visible.at(-1)!;
  const scale = Math.max(1, mean(visible.map(sample => sample.scale)));
  const currentAngle = Math.atan2(Math.abs(current.hip[0] - current.shoulder[0]), current.hip[1] - current.shoulder[1]);
  return visible.slice(0, -1).some(before => {
    const elapsed = current.t - before.t;
    if (elapsed <= 0 || elapsed > 1.8) return false;
    const beforeAngle = Math.atan2(Math.abs(before.hip[0] - before.shoulder[0]), before.hip[1] - before.shoulder[1]);
    const shoulderDrop = (current.shoulder[1] - before.shoulder[1]) / scale;
    const hipDrop = (current.hip[1] - before.hip[1]) / scale;
    return shoulderDrop >= 0.55 && shoulderDrop / elapsed >= 0.40 && hipDrop >= 0.18
      && (currentAngle - beforeAngle >= 0.4 || current.scale <= 0.70 * before.scale);
  });
}

/** Evidence about this track alone: a neighbour's movement cannot confirm it.
 * A high class score for a static lying pose is not a newly observed fall.
 * These checks reject missing evidence rather than infer hidden legs/motion. */
export function actionMotionEvidence(samples: readonly ActionSample[]): ActionMotionEvidence {
  const usable = visibleTorso(samples);
  if (usable.length < 4 || usable.at(-1)!.t - usable[0].t < 1) {
    return { fallTransition: false, runningMotion: false };
  }
  const scale = Math.max(1, mean(usable.map((sample) => sample.scale)));
  const firstY = mean(usable.slice(0, 2).map((sample) => sample.hip[1]));
  const last = usable.at(-1)!;
  const lastY = mean(usable.slice(-2).map((sample) => sample.hip[1]));
  // At least ~30 degrees from upright; allows oblique falls, keeps upright sitting out.
  const tilted = Math.abs(last.hip[0] - last.shoulder[0]) >= 0.58 * Math.abs(last.hip[1] - last.shoulder[1]);
  const nearFloor = good(last.pose, [27, 28]) && Math.abs(centre(last.pose, 27, 28)[1] - last.hip[1]) < 0.65 * scale;
  const fastDrop = usable.some((current,i) => {
    if (!i) return false;
    const previous=usable[i-1],dt=current.t-previous.t;
    return dt>0 && dt<=1.2 && (current.hip[1]-previous.hip[1])/(dt*scale)>=1;
  });
  // A fall from a chair or towards the camera barely moves the hips in the
  // image: the torso rotates instead. Either cue counts when it happens within
  // FALL_RAPID_WINDOW_S, far faster than lying down on purpose (2-4 s at ~3 Hz).
  // A person already lying still never shows it, so static lying stays out.
  let rapidTransition = false;
  for (let i = 0; i < usable.length && !rapidTransition; i += 1) {
    for (let j = i + 1; j < usable.length && usable[j].t - usable[i].t <= FALL_RAPID_WINDOW_S + 1e-6; j += 1) {
      if (torsoTiltDeg(usable[j]) - torsoTiltDeg(usable[i]) >= FALL_RAPID_ROTATION_DEG
        || (usable[j].hip[1] - usable[i].hip[1]) / bodyExtent(usable[i].pose) >= FALL_RAPID_DROP) {
        rapidTransition = true;
        break;
      }
    }
  }
  const fallTransition = ((lastY - firstY) / scale >= 0.35 && (tilted || nearFloor) && fastDrop) || rapidTransition;

  const legs = usable.filter((sample) => good(sample.pose, [25, 26, 27, 28]));
  const speeds: number[] = [];
  for (let i = 1; i < legs.length; i += 1) {
    const previous = legs[i - 1], current = legs[i];
    const dt = current.t - previous.t;
    if (dt <= 0 || dt > 1.2) continue;
    speeds.push(mean([25, 26, 27, 28].map((j) => Math.hypot(
      (current.pose[j][0] - current.hip[0]) - (previous.pose[j][0] - previous.hip[0]),
      (current.pose[j][1] - current.hip[1]) - (previous.pose[j][1] - previous.hip[1]),
    ) / (dt * scale))));
  }
  const upright = Math.abs(last.hip[1] - last.shoulder[1]) > Math.abs(last.hip[0] - last.shoulder[0]);
  // At ~3 Hz a running stride is undersampled: ankles need not cross in the
  // sampled image, especially when facing the camera. Require several moving
  // leg intervals instead; the trained classifier still separates walking.
  const runningMotion = legs.length >= 4 && legs.at(-1)!.t - legs[0].t >= 1
    && speeds.filter((speed) => speed >= 0.3).length >= 3 && mean(speeds) >= 0.5 && upright;
  return { fallTransition, runningMotion };
}

/** Posture-transition evidence over a longer history (sealed fall protocol,
 * reports/fall-sealed-20261125.md): an upright sample followed within
 * FALL_POSTURE_MAX_GAP_S by a down sample (torso tilted or body wider than
 * tall), the head lower by at least FALL_POSTURE_HEAD_DROP of the upright body
 * height, and that down sample recent. At ~3 Hz the fast part of a fall is
 * often between two samples; the before/after poses still show it. Lying still
 * never qualifies: it has no upright sample before. Chosen on validation only. */
export const FALL_POSTURE_HISTORY_S = 6;
const FALL_POSTURE_UPRIGHT_DEG = 30;
const FALL_POSTURE_DOWN_DEG = 55;
const FALL_POSTURE_DOWN_ASPECT = 0.9;
const FALL_POSTURE_MAX_GAP_S = 2.5;
const FALL_POSTURE_RECENT_S = 1.5;
const FALL_POSTURE_HEAD_DROP = 0.25;

type PostureSample = { t: number; tilt: number; aspect: number; headY: number; height: number };

function postureOf(pose: ActionSkeleton): Omit<PostureSample, 't'> | null {
  if (!good(pose, [11, 12, 23, 24])) return null;
  const sh = centre(pose, 11, 12), hip = centre(pose, 23, 24);
  const torso = Math.hypot(sh[0] - hip[0], sh[1] - hip[1]);
  const tilt = Math.acos(Math.max(-1, Math.min(1, -(sh[1] - hip[1]) / Math.max(1e-6, torso)))) * 180 / Math.PI;
  const joints = [0, 11, 12, 23, 24, 25, 26, 27, 28].filter((j) => pose[j][2] >= 0.3);
  const xs = joints.map((j) => pose[j][0]), ys = joints.map((j) => pose[j][1]);
  const width = Math.max(1, Math.max(...xs) - Math.min(...xs));
  const height = Math.max(1, Math.max(...ys) - Math.min(...ys));
  return { tilt, aspect: height / width, headY: pose[0][2] >= 0.3 ? pose[0][1] : sh[1], height };
}

export function fallPostureTransition(samples: readonly Readonly<{ t: number; skeleton: ActionSkeleton | null }>[], now: number): boolean {
  const usable: PostureSample[] = [];
  for (const sample of samples) {
    if (!sample.skeleton || now - sample.t > FALL_POSTURE_HISTORY_S + 1e-9) continue;
    const posture = postureOf(sample.skeleton);
    if (posture) usable.push({ t: sample.t, ...posture });
  }
  const isDown = (s: PostureSample) => s.tilt >= FALL_POSTURE_DOWN_DEG || s.aspect <= FALL_POSTURE_DOWN_ASPECT;
  const downs = usable.filter(isDown);
  if (!downs.length || now - downs[downs.length - 1].t > FALL_POSTURE_RECENT_S) return false;
  for (const up of usable) {
    if (up.tilt > FALL_POSTURE_UPRIGHT_DEG) continue;
    for (const down of downs) {
      if (down.t > up.t && down.t - up.t <= FALL_POSTURE_MAX_GAP_S
        && (down.headY - up.headY) / Math.max(1, up.height) >= FALL_POSTURE_HEAD_DROP) return true;
    }
  }
  return false;
}

type FloorPose = {
  t: number; tilt: number; head: number; x: number; hip: number;
  height: number; width: number; foot: number | null;
};

function floorPose(t: number, pose: ActionSkeleton): FloorPose | null {
  if (![0, 11, 12, 23, 24].every(j => pose[j]?.[2] >= 0.5)) return null;
  const [sx, sy] = centre(pose, 11, 12);
  const [x, hip] = centre(pose, 23, 24);
  const tilt = Math.atan2(Math.abs(sx - x), hip - sy) * 180 / Math.PI;
  const visible = BODY_JOINTS.filter(j => pose[j]?.[2] >= 0.5);
  const xs = visible.map(j => pose[j][0]);
  const ys = visible.map(j => pose[j][1]);
  const ankles = [27, 28].filter(j => pose[j]?.[2] >= 0.5).map(j => pose[j][1]);
  return {
    t, tilt, head: pose[0][1], x, hip,
    height: Math.max(...ys) - Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    foot: ankles.length ? Math.max(...ankles) : null,
  };
}

/** The same track went from upright to near its prior feet and stayed horizontal
 * in a second pose. Uses the old foot level to distinguish a floor impact from
 * sitting or landing on a raised surface. This is geometric evidence, not a
 * replacement probability for the action classifier. */
export function fallNearFloor(samples: readonly Readonly<{ t: number; skeleton: ActionSkeleton | null }>[], now: number): boolean {
  const latest = samples.at(-1);
  if (!latest?.skeleton || latest.t !== now) return false;
  const end = floorPose(now, latest.skeleton);
  const horizontal = (pose: FloorPose) => pose.tilt >= 65 && pose.width >= 1.05 * pose.height;
  if (!end || !horizontal(end)) return false;

  const recent = samples.flatMap(({ t, skeleton }) => {
    const pose = skeleton && now - t <= 3.8 ? floorPose(t, skeleton) : null;
    return pose ? [pose] : [];
  });
  for (const down of recent) {
    if (now - down.t < 0.34 || now - down.t > 1.6 || !horizontal(down)) continue;
    for (const up of recent) {
      const h = up.height;
      if (up.t >= down.t || down.t - up.t > 2.2 || up.tilt > 32 || h < 60 || up.foot === null) continue;
      if (end.height <= 0.52 * h && end.width >= 0.51 * h
        && end.hip - up.hip >= 0.32 * h && end.head - up.head >= 0.4 * h
        && Math.min(end.hip, end.head) >= up.foot - 0.22 * h
        && Math.abs(end.x - up.x) <= 0.85 * h
        && Math.abs(end.x - down.x) <= 0.25 * h && Math.abs(end.hip - down.hip) <= 0.17 * h) return true;
    }
  }
  return false;
}
