/**
 * Pose in shadow: which people to send, how to crop them, and how the answer
 * compares with the posture the dashboard is actually showing.
 *
 * Shadow means exactly this and no more: the pose verdict is counted and
 * displayed in diagnostics. It never changes a label, a box, an alert or a
 * Telegram message. Promotion is a separate, deliberate change made after the
 * comparison has been measured.
 *
 * Kept free of workers and the DOM so every rule here is testable.
 */

import type { PosePostureReason, PosePostureVerdict } from '../lib/ai/pose-posture.ts';

type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;
type Frame = Readonly<{ width: number; height: number }>;
export type HeuristicPosture = 'sitting' | 'standing' | 'unknown';

/** Pose on CPU costs tens of milliseconds per person. More than this many
 * people per sample and the worker would fall behind the scene it describes. */
export const POSE_MAX_PEOPLE = 6;
/** Narrower than this share of the frame and the joints are a few pixels
 * each; the box heuristic already refuses such people (POSTURE_MIN_WIDTH_RATIO). */
export const POSE_MIN_WIDTH_RATIO = 0.06;
export const POSE_MIN_HEIGHT_PX = 48;
/** Room around the box so wrists, feet and a leaning head are not cut off. */
export const POSE_CROP_PAD = 0.15;
/** Posture changes over seconds, not frames. Once a second is plenty for a
 * comparison and keeps the CPU free for the detectors that alert. */
export const POSE_MIN_INTERVAL_MS = 1_000;
/** A result older than this describes people who may have moved. Matches the
 * knife worker's rule. */
export const POSE_RESULT_MAX_AGE_MS = 1_500;

export type PoseTarget = Readonly<{
  /** Index into the people array the page passed in. */
  index: number;
  trackId: number | null;
  heuristic: HeuristicPosture;
  box: Box;
  crop: Readonly<{ x: number; y: number; width: number; height: number }>;
}>;

export function poseCrop(box: Box, frame: Frame, pad = POSE_CROP_PAD) {
  const w = box.x2 - box.x1;
  const h = box.y2 - box.y1;
  const x1 = Math.max(0, Math.floor(box.x1 - w * pad));
  const y1 = Math.max(0, Math.floor(box.y1 - h * pad));
  const x2 = Math.min(frame.width, Math.ceil(box.x2 + w * pad));
  const y2 = Math.min(frame.height, Math.ceil(box.y2 + h * pad));
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

/** Largest people first: they are the ones whose posture drives alerts, and the
 * ones a pose model can actually resolve. */
export function selectPoseTargets(
  people: ReadonlyArray<Box & Readonly<{ trackId?: number; posture?: HeuristicPosture }>>,
  frame: Frame,
  max = POSE_MAX_PEOPLE,
): PoseTarget[] {
  return people
    .map((person, index) => ({ person, index, area: (person.x2 - person.x1) * (person.y2 - person.y1) }))
    .filter(({ person }) => (person.x2 - person.x1) / frame.width >= POSE_MIN_WIDTH_RATIO
      && person.y2 - person.y1 >= POSE_MIN_HEIGHT_PX)
    .sort((a, b) => b.area - a.area)
    .slice(0, max)
    .map(({ person, index }) => ({
      index,
      trackId: person.trackId ?? null,
      heuristic: person.posture ?? 'unknown',
      box: { x1: person.x1, y1: person.y1, x2: person.x2, y2: person.y2 },
      crop: poseCrop(person, frame),
    }));
}

export type PoseShadowTally = Readonly<{
  people: number;
  agree: number;
  /** The heuristic said sitting, pose saw legs extended. The reported defect. */
  heuristicSitPoseStand: number;
  heuristicStandPoseSit: number;
  /** Pose decided; the heuristic had nothing. */
  poseOnly: number;
  poseUnknown: number;
  unknownReasons: Readonly<Partial<Record<PosePostureReason, number>>>;
}>;

export const EMPTY_TALLY: PoseShadowTally = {
  people: 0, agree: 0, heuristicSitPoseStand: 0, heuristicStandPoseSit: 0,
  poseOnly: 0, poseUnknown: 0, unknownReasons: {},
};

export function tallyPoseShadow(
  pairs: ReadonlyArray<Readonly<{ heuristic: HeuristicPosture; pose: PosePostureVerdict }>>,
): PoseShadowTally {
  const reasons: Partial<Record<PosePostureReason, number>> = {};
  let agree = 0; let sitStand = 0; let standSit = 0; let poseOnly = 0; let unknown = 0;
  for (const { heuristic, pose } of pairs) {
    if (pose.posture === 'unknown') {
      unknown += 1;
      reasons[pose.reason] = (reasons[pose.reason] ?? 0) + 1;
    } else if (heuristic === 'unknown') {
      poseOnly += 1;
    } else if (heuristic === pose.posture) {
      agree += 1;
    } else if (heuristic === 'sitting') {
      sitStand += 1;
    } else {
      standSit += 1;
    }
  }
  return {
    people: pairs.length, agree, heuristicSitPoseStand: sitStand, heuristicStandPoseSit: standSit,
    poseOnly, poseUnknown: unknown, unknownReasons: reasons,
  };
}

export function addTallies(left: PoseShadowTally, right: PoseShadowTally): PoseShadowTally {
  const reasons: Partial<Record<PosePostureReason, number>> = { ...left.unknownReasons };
  for (const [key, value] of Object.entries(right.unknownReasons) as Array<[PosePostureReason, number]>) {
    reasons[key] = (reasons[key] ?? 0) + value;
  }
  return {
    people: left.people + right.people,
    agree: left.agree + right.agree,
    heuristicSitPoseStand: left.heuristicSitPoseStand + right.heuristicSitPoseStand,
    heuristicStandPoseSit: left.heuristicStandPoseSit + right.heuristicStandPoseSit,
    poseOnly: left.poseOnly + right.poseOnly,
    poseUnknown: left.poseUnknown + right.poseUnknown,
    unknownReasons: reasons,
  };
}

const REASON_LABEL: Partial<Record<PosePostureReason, string>> = {
  'no-pose-found': 'không thấy khung xương',
  'legs-not-visible': 'không thấy chân',
  'ambiguous-leg-angle': 'góc chân mơ hồ',
  'no-torso': 'không thấy thân',
  'torso-not-upright': 'thân không thẳng',
  'pose-outside-box': 'lệch hộp',
  'sides-disagree': 'hai chân trái nhau',
};

/** One line for the diagnostics panel. Leads with the disagreement that matters. */
export function describePoseShadow(input: Readonly<{
  status: 'unavailable' | 'loading' | 'ready' | 'failed';
  tally: PoseShadowTally;
  p50LatencyMs: number | null;
  lastError: string | null;
}>): string {
  if (input.status === 'unavailable') return 'Không chạy';
  if (input.status === 'loading') return 'Đang tải model pose…';
  if (input.status === 'failed') return `Lỗi · ${input.lastError ?? 'không rõ'}`;
  const t = input.tally;
  if (!t.people) return 'Sẵn sàng · chưa có người đủ lớn để đo';
  const decided = t.agree + t.heuristicSitPoseStand + t.heuristicStandPoseSit;
  const topReason = (Object.entries(t.unknownReasons) as Array<[PosePostureReason, number]>)
    .sort((a, b) => b[1] - a[1])[0];
  return [
    `${t.people} lượt đo`,
    `khớp ${t.agree}/${decided}`,
    `heuristic Ngồi→pose Đứng ${t.heuristicSitPoseStand}`,
    `Đứng→Ngồi ${t.heuristicStandPoseSit}`,
    `pose chưa rõ ${t.poseUnknown}${topReason ? ` (chủ yếu ${REASON_LABEL[topReason[0]] ?? topReason[0]})` : ''}`,
    input.p50LatencyMs === null ? null : `p50 ${input.p50LatencyMs}ms`,
  ].filter(Boolean).join(' · ');
}
