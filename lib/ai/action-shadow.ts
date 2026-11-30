/**
 * Action shadow: scores every tracked person's last few seconds of pose for
 * the active trial classes (currently falling and running), and only counts.
 *
 * It exists to measure, on the deployment camera, how often the candidate in
 * reports/pose-action-shadow-20261028.md would have raised an alarm during
 * ordinary hours. It never alerts, never writes, never sends: the output is a
 * tally and the last few moments it fired, for the operator to compare with
 * what actually happened. Nothing here is a BehaviorKind, and
 * lib/ai/decision-engine.ts cannot see it.
 *
 * Each pose run gives a skeleton (or none) for each tracked person measured in
 * that run. A person's window is their samples in the last ACTION_WINDOW_S
 * seconds; the second slot is the other person whose hips stayed nearest over
 * the same runs, as the training clips had two people. A window at or above a
 * class's threshold plus motion and temporal checks flags it; flags of one class less than
 * ACTION_EPISODE_GAP_S apart are one event, however many people they came from,
 * because that is how many alarms an operator would have received.
 */

import { ACTION_WINDOW_S, actionWindowFeatures, actionWindowFeaturesV2, type ActionSample, type ActionSkeleton } from './action-features.ts';
import { predictActionProba, type ActionDangerClass, type ActionModel } from './action-model.ts';
import { FALL_POSTURE_HISTORY_S, fallPostureTransition, fallNearFloor, actionMotionEvidence, fallTrajectory, sampledFallTransition } from './action-motion.ts';

export const ACTION_EPISODE_GAP_S = 5;
/** A gap longer than this between pose runs is a stopped or stalled camera,
 * not monitored time. */
export const ACTION_MAX_RUN_GAP_S = 10;
const MAX_TRACKS = 64;
const MAX_RECENT_EVENTS = 10;
const GAP_HISTORY = 64;

export type ActionObservation = Readonly<{ trackId: number; skeleton: ActionSkeleton | null }>;

export type ActionShadowEvent = Readonly<{
  kind: ActionDangerClass;
  /** Wall-clock milliseconds of the first flagged window, for matching against
   * what the operator saw. */
  startedAt: number;
  trackIds: readonly number[];
  peak: number;
  windows: number;
}>;

/** A current model result, not an alert or a calibrated accuracy estimate. */
export type ActionTrialScore = Readonly<{
  trackId: number;
  captureTimeMs: number;
  probabilities: Readonly<Record<ActionDangerClass, number>>;
  detected: readonly ActionDangerClass[];
  pending: readonly ActionDangerClass[];
  checks: Readonly<Partial<Record<ActionDangerClass, string>>>;
}>;

export type ActionFallConfirmation = Readonly<{
  episode: number;
  trackId: number;
  captureTimeMs: number;
  probability: number;
  nearFloor?: true;
}>;

export const ACTION_SCORE_MAX_AGE_MS = 2_000;

export function isFreshActionResult(captureTimeMs: number, nowMs: number): boolean {
  const age = nowMs - captureTimeMs;
  return Number.isFinite(age) && age >= 0 && age <= ACTION_SCORE_MAX_AGE_MS;
}

export type ActionShadowSummary = Readonly<{
  poseRuns: number;
  posesSeen: number;
  targets: readonly ActionDangerClass[];
  thresholds: Readonly<Record<ActionDangerClass, number>>;
  windowsScored: number;
  monitoredSeconds: number;
  flaggedWindows: Readonly<Record<ActionDangerClass, number>>;
  events: Readonly<Record<ActionDangerClass, number>>;
  recent: readonly ActionShadowEvent[];
  /** Median seconds between pose runs: the model was trained for 0.33-0.6 s. */
  medianRunGapS: number | null;
}>;

type Entry = { t: number; skeleton: ActionSkeleton | null };
type OpenEvent = { event: ActionShadowEvent; lastFlagT: number };
type ActionShadowOptions = Readonly<{
  singlePerson?: boolean;
  fallPreview?: boolean;
  fallMotion?: 'original' | 'sampled' | 'trajectory';
  fallSupport?: 'hysteresis';
}>;
type Confirmation = { since: number; last: number; count: number; peak: number };

const ACTIONS: readonly ActionDangerClass[] = ['fighting', 'falling', 'running'];
export const ACTION_CONFIRM_MS = 800;
const FALL_CONFIRM_MS = 300;
const FALL_MOTION_MEMORY_S = 1.2;
/** v2 models only: a person whose pose vanished this recently is still scored, because a
 * fallen person is often lost by the pose model right after the drop. */
export const ACTION_V2_LOST_POSE_SCORE_S = 1.2;
export const ACTION_CONFIRM_MAX_GAP_MS = 1_200;

function hipCentre(skeleton: ActionSkeleton): [number, number] {
  return [(skeleton[23][0] + skeleton[24][0]) / 2, (skeleton[23][1] + skeleton[24][1]) / 2];
}

export class ActionShadow {
  private readonly model: ActionModel;
  private readonly wallClock: () => number;
  private readonly options: ActionShadowOptions;
  private readonly classIndex: Readonly<Record<ActionDangerClass, number>>;
  private histories = new Map<number, Entry[]>();
  private fallPostureHistories = new Map<number, Entry[]>();
  private lastT: number | null = null;
  private gaps: number[] = [];
  private windowsScored = 0;
  private poseRuns = 0;
  private posesSeen = 0;
  private monitoredSeconds = 0;
  private flagged: Record<ActionDangerClass, number> = { fighting: 0, falling: 0, running: 0 };
  private counts: Record<ActionDangerClass, number> = { fighting: 0, falling: 0, running: 0 };
  private open: Partial<Record<ActionDangerClass, OpenEvent>> = {};
  private recent: ActionShadowEvent[] = [];
  private scores = new Map<number, ActionTrialScore>();
  private fallConfirmations = new Map<number, ActionFallConfirmation>();
  private confirmations = new Map<number, Partial<Record<ActionDangerClass, Confirmation>>>();
  private fallMotionAt = new Map<number, number>();
  /** Schema v2: fall block features, scoring after pose loss, no hand-written fall motion gate. */
  private readonly v2: boolean;

  constructor(model: ActionModel, wallClock: () => number, options: ActionShadowOptions = {}) {
    this.model = model;
    this.wallClock = wallClock;
    this.options = options;
    this.v2 = model.schema === 'visionai.action_model.v2';
    this.classIndex = { fighting: model.classes.indexOf('fighting'), falling: model.classes.indexOf('falling'), running: model.classes.indexOf('running') };
  }

  /** One pose run: its capture time (monotonic ms) and every tracked person it measured. */
  observe(captureTimeMs: number, observations: readonly ActionObservation[]): void {
    const t = captureTimeMs / 1000;
    if (!Number.isFinite(t) || (this.lastT !== null && t <= this.lastT)) return;
    if (this.lastT !== null) {
      const gap = t - this.lastT;
      if (gap <= ACTION_MAX_RUN_GAP_S) {
        this.monitoredSeconds += gap;
        this.gaps.push(gap);
        if (this.gaps.length > GAP_HISTORY) this.gaps.shift();
      }
    }
    this.lastT = t;
    this.poseRuns += 1;
    this.posesSeen += observations.filter((observation) => observation.skeleton !== null).length;
    for (const { trackId, skeleton } of observations) {
      if (!skeleton && !this.v2) this.confirmations.delete(trackId);
      const history = this.histories.get(trackId) ?? [];
      history.push({ t, skeleton });
      this.histories.delete(trackId);
      this.histories.set(trackId, history.filter((entry) => entry.t > t - ACTION_WINDOW_S - 1e-9));
      if (this.model.danger_classes.includes('falling')) {
        const posture = this.fallPostureHistories.get(trackId) ?? [];
        posture.push({ t, skeleton });
        this.fallPostureHistories.set(trackId, posture.filter((entry) => entry.t > t - FALL_POSTURE_HISTORY_S - 1e-9));
      }
    }
    for (const [trackId, history] of this.histories) {
      if (!history.length || history[history.length - 1].t <= t - ACTION_WINDOW_S || this.histories.size > MAX_TRACKS) {
        this.histories.delete(trackId);
        this.fallPostureHistories.delete(trackId);
        this.confirmations.delete(trackId);
        this.fallConfirmations.delete(trackId);
        this.fallMotionAt.delete(trackId);
      }
    }
    for (const { trackId, skeleton } of observations) {
      if (skeleton) this.score(trackId, t);
      else if (this.v2 && this.recentlySeen(trackId, t)) this.score(trackId, t);
    }
  }

  private recentlySeen(trackId: number, t: number): boolean {
    const history = this.histories.get(trackId);
    if (!history) return false;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].skeleton) return history[i].t < t && t - history[i].t <= ACTION_V2_LOST_POSE_SCORE_S + 1e-9;
    }
    return false;
  }

  private partnerOf(trackId: number, own: readonly Entry[]): Map<number, ActionSkeleton> | null {
    let best: { distance: number; at: Map<number, ActionSkeleton> } | null = null;
    for (const [otherId, history] of this.histories) {
      if (otherId === trackId) continue;
      const at = new Map<number, ActionSkeleton>();
      let sum = 0;
      for (const entry of own) {
        const match = history.find((other) => other.t === entry.t && other.skeleton);
        if (!match?.skeleton || !entry.skeleton) continue;
        at.set(entry.t, match.skeleton);
        const [ax, ay] = hipCentre(entry.skeleton);
        const [bx, by] = hipCentre(match.skeleton);
        sum += Math.sqrt((ax - bx) ** 2 + (ay - by) ** 2);
      }
      if (!at.size) continue;
      const distance = sum / at.size;
      if (!best || distance < best.distance) best = { distance, at };
    }
    return best?.at ?? null;
  }

  private score(trackId: number, t: number) {
    const own = this.histories.get(trackId) ?? [];
    const partner = this.options.singlePerson ? null : this.partnerOf(trackId, own);
    const samples: ActionSample[] = own.map((entry) => ({ t: entry.t, slots: [entry.skeleton, partner?.get(entry.t) ?? null] }));
    const features = this.v2 ? actionWindowFeaturesV2(samples) : actionWindowFeatures(samples);
    const nearFloor = fallNearFloor(this.fallPostureHistories.get(trackId) ?? [], t);
    if (!features && !nearFloor) { this.confirmations.delete(trackId); return; }
    if (features) this.windowsScored += 1;
    const proba = features ? predictActionProba(this.model, features) : [];
    const probabilities = { fighting: proba[this.classIndex.fighting] ?? 0, falling: proba[this.classIndex.falling] ?? 0,
      running: proba[this.classIndex.running] ?? 0 };
    const motion = actionMotionEvidence(samples);
    const transition = this.options.fallMotion === 'sampled' ? sampledFallTransition(samples)
      : this.options.fallMotion === 'trajectory' ? motion.fallTransition || fallTrajectory(samples)
        : motion.fallTransition;
    if (transition) this.fallMotionAt.set(trackId, t);
    const detected: ActionDangerClass[] = [];
    const pending: ActionDangerClass[] = [];
    const checks: Partial<Record<ActionDangerClass, string>> = {};
    const confirmations = this.confirmations.get(trackId) ?? {};
    for (const kind of this.model.danger_classes) {
      if (kind === 'falling' && nearFloor) {
        detected.push(kind);
        checks[kind] = 'Đã hạ thấp nhanh và giữ tư thế nằm sát sàn.';
        delete confirmations[kind];
        continue;
      }
      if (!features) continue;
      const threshold = this.model.thresholds[kind];
      const support = kind === 'falling' && this.options.fallSupport === 'hysteresis' ? 0.7 * threshold : threshold;
      const above = probabilities[kind] >= support;
      // A fall transition can precede the classifier's peak. Keep that
      // observation briefly so a later high score can confirm the same fall.
      const motionOk = kind === 'falling' && this.v2 ? true
        : kind === 'falling' ? t - (this.fallMotionAt.get(trackId) ?? -Infinity) <= FALL_MOTION_MEMORY_S
        || (this.options.fallPreview && fallPostureTransition(this.fallPostureHistories.get(trackId) ?? [], t))
        : kind === 'running' ? motion.runningMotion : true;
      if (!above || !motionOk) {
        delete confirmations[kind];
        if (!motionOk) checks[kind] = kind === 'falling'
          ? 'Chưa thấy chuyển động ngã xuống' : 'Chưa thấy chân chuyển động đủ rõ';
        else if (!above) checks[kind] = 'Có chuyển động · điểm mô hình chưa đủ';
        continue;
      }
      if (kind === 'fighting') { detected.push(kind); continue; }
      const previous = confirmations[kind];
      const ms = t * 1000;
      const current = previous && ms - previous.last <= ACTION_CONFIRM_MAX_GAP_MS
        ? { ...previous, last: ms, count: previous.count + 1, peak: Math.max(previous.peak, probabilities[kind]) }
        : { since: ms, last: ms, count: 1, peak: probabilities[kind] };
      confirmations[kind] = current;
      const fallPreview = kind === 'falling' && this.options.fallPreview;
      const runsRequired = fallPreview ? 1 : 2;
      const timeRequired = kind === 'falling' ? (fallPreview ? 0 : FALL_CONFIRM_MS) : ACTION_CONFIRM_MS;
      if (current.peak >= threshold && current.count >= runsRequired && ms - current.since >= timeRequired) detected.push(kind);
      else { pending.push(kind); checks[kind] = 'Đang xác minh qua nhiều lần chấm'; }
    }
    this.confirmations.delete(trackId);
    this.confirmations.set(trackId, confirmations);
    this.scores.delete(trackId);
    this.scores.set(trackId, {
      trackId, captureTimeMs: t * 1000, probabilities,
      detected, pending, checks,
    });
    if (this.scores.size > MAX_TRACKS) this.scores.delete(this.scores.keys().next().value!);
    for (const kind of detected) {
      const p = kind === 'falling' && this.options.fallSupport === 'hysteresis'
        ? confirmations.falling?.peak ?? probabilities.falling
        : probabilities[kind];
      this.flagged[kind] += 1;
      const current = this.open[kind];
      if (current && t - current.lastFlagT <= ACTION_EPISODE_GAP_S) {
        const event = current.event;
        current.lastFlagT = t;
        current.event = {
          ...event,
          trackIds: event.trackIds.includes(trackId) ? event.trackIds : [...event.trackIds, trackId],
          peak: Math.max(event.peak, p),
          windows: event.windows + 1,
        };
        const at = this.recent.lastIndexOf(event);
        if (at >= 0) this.recent[at] = current.event;
        continue;
      }
      const event: ActionShadowEvent = { kind, startedAt: this.wallClock(), trackIds: [trackId], peak: p, windows: 1 };
      this.open[kind] = { event, lastFlagT: t };
      this.counts[kind] += 1;
      this.recent.push(event);
      if (this.recent.length > MAX_RECENT_EVENTS) this.recent.shift();
    }
    // The next pose can score lower after the person lands. Keep the actual
    // confirmation so a subsequent fresh camera frame can still use it.
    if (detected.includes('falling')) {
      const probability = this.options.fallSupport === 'hysteresis'
        ? confirmations.falling?.peak ?? probabilities.falling
        : probabilities.falling;
      this.fallConfirmations.set(trackId, {
        episode: this.counts.falling, trackId, captureTimeMs: t * 1000, probability,
        ...(nearFloor ? { nearFloor: true as const } : {}),
      });
    }
  }

  /** Track ids are about to be reissued: forget whose pose was whose, keep the counts. */
  resetTracks(): void {
    this.histories.clear();
    this.fallPostureHistories.clear();
    this.lastT = null;
    this.scores.clear();
    this.open = {};
    this.confirmations.clear();
    this.fallConfirmations.clear();
    this.fallMotionAt.clear();
  }

  /** Expire results when pose stops, the person leaves, or the stream stalls. */
  latest(nowMs: number): readonly ActionTrialScore[] {
    return [...this.scores.values()].filter((score) => isFreshActionResult(score.captureTimeMs, nowMs));
  }

  latestFalls(nowMs: number): readonly ActionFallConfirmation[] {
    return [...this.fallConfirmations.values()].filter((fall) => isFreshActionResult(fall.captureTimeMs, nowMs));
  }

  summary(): ActionShadowSummary {
    const sorted = [...this.gaps].sort((a, b) => a - b);
    return {
      poseRuns: this.poseRuns,
      posesSeen: this.posesSeen,
      targets: this.model.danger_classes,
      thresholds: this.model.thresholds,
      windowsScored: this.windowsScored,
      monitoredSeconds: this.monitoredSeconds,
      flaggedWindows: { ...this.flagged },
      events: { ...this.counts },
      recent: [...this.recent],
      medianRunGapS: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    };
  }
}

const KIND_LABEL: Readonly<Record<ActionDangerClass, string>> = { fighting: 'đánh nhau', falling: 'ngã', running: 'chạy' };

function clock(ms: number): string {
  const date = new Date(ms);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** One diagnostics line. Says "thử, không cảnh báo" every time so nobody reads
 * a count as an alert that was missed. */
export function describeActionShadow(summary: ActionShadowSummary): string {
  const hours = summary.monitoredSeconds / 3600;
  const perHour = (n: number) => (hours >= 0.05 ? ` (${(n / hours).toFixed(1)}/giờ)` : '');
  const parts = [
    `thử, không cảnh báo · ${hours.toFixed(2)} giờ · ${summary.windowsScored} cửa sổ`,
    ...ACTIONS.filter((kind) => summary.targets.includes(kind)).map((kind) => `${KIND_LABEL[kind]} ${summary.events[kind]} lần${perHour(summary.events[kind])}`),
    summary.medianRunGapS === null ? 'nhịp pose ?' : `nhịp pose ${summary.medianRunGapS.toFixed(2)} s`,
  ];
  const last = summary.recent.slice(-3).reverse()
    .map((event) => `${KIND_LABEL[event.kind]} ${clock(event.startedAt)} #${event.trackIds.join('+')} p${event.peak.toFixed(2)}`);
  if (last.length) parts.push(`gần nhất: ${last.join(', ')}`);
  return parts.join(' · ');
}
