/**
 * Pose: which people to send, how to crop them, and how the answer compares
 * with the box heuristic on the same frame.
 *
 * The comparison is diagnostics. The verdict itself reaches posture through one
 * route only: PoseClient.verdictFor() -> stabilizePostureDetections() ->
 * lib/ai/posture-fusion.ts, which prefers a fresh decided verdict over the box.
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
/** A blocked worker must be discarded; shadow may never hold an inference slot forever. */
export const POSE_FRAME_TIMEOUT_MS = 1_500;
export const POSE_INIT_TIMEOUT_MS = 15_000;
export const POSE_MAX_TRACK_SUMMARIES = 64;
/** CPU guard for the pose worker, not a posture threshold or a production latency claim. */
export const POSE_COMPUTE_BUDGET_MS = 300;
/** Upper bound on the back-off after an over-budget run; the actual wait is
 * twice the run's latency, capped here. */
export const POSE_OVER_BUDGET_BACKOFF_MS = 5_000;

export type PoseTarget = Readonly<{
  /** Index into the people array the page passed in. */
  index: number;
  trackId: number | null;
  heuristic: HeuristicPosture;
  box: Box;
  crop: Readonly<{ x: number; y: number; width: number; height: number }>;
}>;

export type PoseFrameIdentity = Readonly<{ generation: number; frameId: number; captureTime: number }>;

/** Reject a delayed answer after a camera switch, discontinuity or newer frame. */
export function isCurrentPoseResult(
  pending: PoseFrameIdentity | null,
  result: PoseFrameIdentity,
  generation: number,
  nowMs: number,
): boolean {
  return pending !== null
    && pending.generation === generation
    && result.generation === pending.generation
    && result.frameId === pending.frameId
    && result.captureTime === pending.captureTime
    && Number.isFinite(nowMs)
    && nowMs >= pending.captureTime
    && nowMs - pending.captureTime <= POSE_RESULT_MAX_AGE_MS;
}

export function poseCrop(box: Box, frame: Frame, pad = POSE_CROP_PAD) {
  const w = box.x2 - box.x1;
  const h = box.y2 - box.y1;
  // MediaPipe's normalized rectangle path expects a square input. Keep the
  // detector box inside that square and shift the crop at frame boundaries.
  const side = Math.min(Math.min(frame.width, frame.height), Math.ceil(Math.max(w, h) * (1 + 2 * pad)));
  // A square that fits inside the frame cannot contain a tall person in a
  // portrait frame, or a wide fallen person in landscape. Keep the full ROI;
  // the worker pads this exceptional rectangle to square before inference.
  if (Math.max(w, h) > side) {
    const x = Math.max(0, Math.floor(box.x1 - w * pad));
    const y = Math.max(0, Math.floor(box.y1 - h * pad));
    return { x, y, width: Math.min(frame.width, Math.ceil(box.x2 + w * pad)) - x,
      height: Math.min(frame.height, Math.ceil(box.y2 + h * pad)) - y };
  }
  const x = Math.max(0, Math.min(Math.floor((box.x1 + box.x2 - side) / 2), frame.width - side));
  const y = Math.max(0, Math.min(Math.floor((box.y1 + box.y2 - side) / 2), frame.height - side));
  return { x, y, width: side, height: side };
}

/** Largest people first: they are the ones whose posture drives alerts, and the
 * ones a pose model can actually resolve. */
export function selectPoseTargets(
  people: ReadonlyArray<Box & Readonly<{ trackId?: number; posture?: HeuristicPosture }>>,
  frame: Frame,
  max = POSE_MAX_PEOPLE,
): PoseTarget[] {
  if (!Number.isFinite(frame.width) || !Number.isFinite(frame.height)
    || frame.width <= 0 || frame.height <= 0 || max <= 0) return [];
  return people
    .map((person, index) => ({ person, index, area: (person.x2 - person.x1) * (person.y2 - person.y1) }))
    .filter(({ person }) => [person.x1, person.y1, person.x2, person.y2].every(Number.isFinite)
      && person.x2 > person.x1 && person.y2 > person.y1
      && person.x1 >= 0 && person.y1 >= 0 && person.x2 <= frame.width && person.y2 <= frame.height
      && (person.x2 - person.x1) / frame.width >= POSE_MIN_WIDTH_RATIO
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

export type PoseTrackComparison = Readonly<{
  trackId: number;
  samples: number;
  agreements: number;
  resolvedUnknowns: number;
  disagreements: number;
  candidateUnknowns: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
}>;

export type PoseComparisonPair = Readonly<{
  trackId: number | null;
  heuristic: HeuristicPosture;
  pose: PosePostureVerdict;
  /** The person box the verdict was measured in. */
  box?: Box;
}>;

/** Counts observations, not people or accuracy. IDs are scoped to one uninterrupted camera run. */
export function addTrackComparisons(
  previous: ReadonlyMap<number, PoseTrackComparison>,
  pairs: readonly PoseComparisonPair[],
  latencyMs: number,
): Map<number, PoseTrackComparison> {
  const next = new Map(previous);
  for (const pair of pairs) {
    if (pair.trackId === null || !Number.isSafeInteger(pair.trackId) || pair.trackId < 0) continue;
    const old = next.get(pair.trackId) ?? {
      trackId: pair.trackId, samples: 0, agreements: 0, resolvedUnknowns: 0,
      disagreements: 0, candidateUnknowns: 0, totalLatencyMs: 0, maxLatencyMs: 0,
    };
    next.set(pair.trackId, {
      ...old,
      samples: old.samples + 1,
      agreements: old.agreements + Number(pair.heuristic !== 'unknown' && pair.heuristic === pair.pose.posture),
      resolvedUnknowns: old.resolvedUnknowns + Number(pair.heuristic === 'unknown' && pair.pose.posture !== 'unknown'),
      disagreements: old.disagreements + Number(pair.heuristic !== 'unknown'
        && pair.pose.posture !== 'unknown' && pair.heuristic !== pair.pose.posture),
      candidateUnknowns: old.candidateUnknowns + Number(pair.pose.posture === 'unknown'),
      totalLatencyMs: old.totalLatencyMs + latencyMs,
      maxLatencyMs: Math.max(old.maxLatencyMs, latencyMs),
    });
    if (next.size > POSE_MAX_TRACK_SUMMARIES) next.delete(next.keys().next().value!);
  }
  return next;
}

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
  'person-clipped': 'người bị cắt bởi mép khung',
  'sides-disagree': 'hai chân trái nhau',
};

/** One line for the diagnostics panel. Leads with the disagreement that matters. */
export function describePoseShadow(input: Readonly<{
  status: 'unavailable' | 'loading' | 'ready' | 'failed';
  tally: PoseShadowTally;
  p50LatencyMs: number | null;
  lastError: string | null;
  retryInMs?: number | null;
  tracks?: readonly PoseTrackComparison[];
  timeouts?: number;
  errors?: number;
  staleResults?: number;
  overBudgetFrames?: number;
}>): string {
  const health = [
    input.timeouts ? `timeout ${input.timeouts}` : null,
    input.errors ? `lỗi ${input.errors}` : null,
    input.staleResults ? `kết quả cũ bỏ ${input.staleResults}` : null,
    input.overBudgetFrames ? `vượt ngân sách ${input.overBudgetFrames}` : null,
  ].filter(Boolean).join(' · ');
  // Says how the verdict is used, so a stalled worker is read as "posture is
  // box-only right now", not as a fault in the alerts.
  const isolation = 'ưu tiên khi còn mới · không có thì dùng hộp';
  if (input.status === 'unavailable') return `Không chạy · ${isolation}`;
  if (input.status === 'loading') {
    const phase = input.retryInMs === null || input.retryInMs === undefined
      ? 'Đang tải model pose…'
      : `Chờ thử lại pose ${Math.ceil(input.retryInMs / 1000)}s`;
    return `${phase}${health ? ` · ${health}` : ''} · ${isolation}`;
  }
  if (input.status === 'failed') return `Lỗi · ${input.lastError ?? 'không rõ'}${health ? ` · ${health}` : ''} · ${isolation}`;
  const t = input.tally;
  if (!t.people) return `Sẵn sàng · chưa có người đủ lớn để đo${health ? ` · ${health}` : ''} · ${isolation}`;
  const decided = t.agree + t.heuristicSitPoseStand + t.heuristicStandPoseSit;
  const topReason = (Object.entries(t.unknownReasons) as Array<[PosePostureReason, number]>)
    .sort((a, b) => b[1] - a[1])[0];
  return [
    `${t.people} lượt đo`,
    `khớp ${t.agree}/${decided}`,
    `heuristic Ngồi→pose Đứng ${t.heuristicSitPoseStand}`,
    `Đứng→Ngồi ${t.heuristicStandPoseSit}`,
    `pose giải unknown ${t.poseOnly}`,
    `pose chưa rõ ${t.poseUnknown}${topReason ? ` (chủ yếu ${REASON_LABEL[topReason[0]] ?? topReason[0]})` : ''}`,
    input.p50LatencyMs === null ? null : `p50 ${input.p50LatencyMs}ms`,
    input.tracks?.length ? `theo track (${input.tracks.length}): ${input.tracks.slice(-3).map((track) => `#${track.trackId}: khớp ${track.agreements}, giải unknown ${track.resolvedUnknowns}, bất đồng ${track.disagreements}, pose chưa rõ ${track.candidateUnknowns}, max ${Math.round(track.maxLatencyMs)}ms`).join(' / ')}` : null,
    health || null,
    isolation,
  ].filter(Boolean).join(' · ');
}
