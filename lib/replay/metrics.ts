/**
 * Score a replay against ground truth and report what an operator actually needs
 * to decide whether to deploy something.
 *
 * Deliberately not a single accuracy number. Per-class precision/recall/F1 and a
 * confusion matrix say what the detector does; false alarms per camera-hour on
 * ordinary footage and missed-event rate say what the *system* does; detection
 * delay says whether an alert arrives in time to matter; ID switches and posture
 * flips say whether the temporal machinery is stable. A benchmark reporting only
 * the first group can look excellent while being unusable.
 *
 * Every figure is reported with its denominator, and a figure with no ground truth
 * behind it is `null` rather than 0.
 */

import type { BehaviorEvent, BehaviorKind } from '../ai/decision-engine.ts';
import type { ReplayFrameResult, ReplayResult } from './replay.ts';

/** A behaviour that genuinely happens in the clip, as a time interval. Intervals
 * rather than instants because "the alert should fire while this is happening" is
 * the claim being tested, and a frame-exact expectation would measure the
 * annotator's reflexes. */
export type GroundTruthEvent = Readonly<{
  videoId: string;
  behavior: BehaviorKind;
  startMs: number;
  endMs: number;
  /** Optional: which ground-truth person, when the annotation identifies one. */
  subject?: string;
}>;

export type Counts = Readonly<{ tp: number; fp: number; fn: number }>;

export type BehaviorMetrics = Readonly<{
  counts: Counts;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  /** Share of true behaviours that produced no alert. */
  missedEventRate: number | null;
  /** How long after a behaviour started the alert arrived, in ms. */
  detectionDelayMs: Readonly<{ p50: number | null; p95: number | null; samples: number }>;
}>;

export type PostureConfusion = Readonly<Record<string, Readonly<Record<string, number>>>>;

export type ReplayReport = Readonly<{
  coverage: Readonly<{
    clips: number;
    frames: number;
    framesScored: number;
    framesSkipped: number;
    durationMs: number;
    cameraHours: number;
    byCondition: Readonly<Record<string, Readonly<Record<string, number>>>>;
  }>;
  behaviors: Readonly<Record<string, BehaviorMetrics>>;
  /** False alarms per camera-hour, overall and per behaviour. The headline number
   * for an alerting system: precision alone hides how often an operator is
   * interrupted, because it is relative to alerts rather than to time. */
  falseAlarmsPerCameraHour: Readonly<{ overall: number | null } & Record<string, number | null>>;
  posture: Readonly<{
    confusion: PostureConfusion | null;
    flips: number;
    unstableFlips: number | null;
  }>;
  tracking: Readonly<{ tracksCreated: number; idSwitches: number | null }>;
  /** Stated limits, carried in the report so a number cannot be quoted without
   * them. */
  caveats: readonly string[];
}>;

export type ReplayScoringInput = Readonly<{
  clips: ReadonlyMap<string, ReplayResult>;
  groundTruth: readonly GroundTruthEvent[];
  /** Behaviours annotated in this corpus. A behaviour absent from this list is
   * reported as null rather than as perfect, because an absence of annotations is
   * not an absence of the behaviour. */
  annotatedBehaviors: readonly BehaviorKind[];
  /** Tolerance after a ground-truth interval ends within which an alert still
   * counts as matching it, covering the confirmation window. */
  matchToleranceMs?: number;
  caveats?: readonly string[];
}>;

const DEFAULT_MATCH_TOLERANCE_MS = 3_000;

function percentile(values: readonly number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export function scoreReplay(input: ReplayScoringInput): ReplayReport {
  const tolerance = input.matchToleranceMs ?? DEFAULT_MATCH_TOLERANCE_MS;
  let frames = 0;
  let framesScored = 0;
  let framesSkipped = 0;
  let durationMs = 0;
  let tracksCreated = 0;
  let idSwitches: number | null = null;
  let postureFlips = 0;
  let unstableFlips: number | null = null;
  const byCondition: Record<string, Record<string, number>> = {
    distance: {}, occlusion: {}, lighting: {},
  };
  const allEvents: Array<BehaviorEvent & { videoId: string; truthSubject: string | undefined }> = [];
  const allFrames: ReplayFrameResult[] = [];

  for (const [videoId, result] of input.clips) {
    frames += result.frames.length;
    framesScored += result.tracking.framesScored;
    framesSkipped += result.tracking.framesSkipped;
    durationMs += result.durationMs;
    tracksCreated += result.tracking.tracksCreated;
    postureFlips += result.tracking.postureFlips;
    if (result.tracking.idSwitches !== null) idSwitches = (idSwitches ?? 0) + result.tracking.idSwitches;
    if (result.tracking.unstablePostureFlips !== null) {
      unstableFlips = (unstableFlips ?? 0) + result.tracking.unstablePostureFlips;
    }
    // Repeat/stale reads retain the last fresh frame id but have no assigned
    // tracks. They must not replace the frame that actually emitted the alert.
    const eventFrames = new Map(result.frames.filter((frame) => frame.sample.status === 'fresh')
      .map((frame) => [frame.sample.frameId, frame]));
    for (const event of result.events) {
      const frame = eventFrames.get(event.frameId);
      const personIndex = event.trackId === null ? -1 : frame?.trackIds.indexOf(event.trackId) ?? -1;
      allEvents.push({ ...event, videoId,
        truthSubject: personIndex < 0 ? undefined : frame?.frame.people[personIndex]?.truthTrackId });
    }
    allFrames.push(...result.frames);
    for (const frame of result.frames) {
      for (const field of ['distance', 'occlusion', 'lighting'] as const) {
        const bucket = frame.frame.conditions?.[field] ?? 'unknown';
        byCondition[field][bucket] = (byCondition[field][bucket] ?? 0) + 1;
      }
    }
  }

  // Reminders are the same incident re-announced, so they are neither a new true
  // positive nor a new false alarm.
  const firstAlerts = allEvents.filter((event) => !event.reminder);
  const cameraHours = durationMs / 3_600_000;
  const behaviors: Record<string, BehaviorMetrics> = {};
  const falseAlarms: Record<string, number | null> = {};
  let totalFalsePositives = 0;

  for (const behavior of input.annotatedBehaviors) {
    const truths = input.groundTruth.filter((item) => item.behavior === behavior);
    const alerts = firstAlerts.filter((event) => event.behavior === behavior);
    const matchedTruths = new Set<number>();
    const delays: number[] = [];
    let truePositives = 0;
    let falsePositives = 0;

    for (const alert of alerts) {
      const index = truths.findIndex((truth, truthIndex) => !matchedTruths.has(truthIndex)
        && alert.videoId === truth.videoId
        && (truth.subject === undefined || alert.truthSubject === truth.subject)
        && alert.captureTime >= truth.startMs
        && alert.captureTime <= truth.endMs + tolerance);
      if (index < 0) {
        falsePositives += 1;
        continue;
      }
      matchedTruths.add(index);
      truePositives += 1;
      delays.push(alert.captureTime - truths[index].startMs);
    }
    const falseNegatives = truths.length - matchedTruths.size;
    const precision = ratio(truePositives, truePositives + falsePositives);
    const recall = ratio(truePositives, truePositives + falseNegatives);
    behaviors[behavior] = {
      counts: { tp: truePositives, fp: falsePositives, fn: falseNegatives },
      precision,
      recall,
      f1: precision !== null && recall !== null && precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : null,
      missedEventRate: ratio(falseNegatives, truths.length),
      detectionDelayMs: {
        p50: percentile(delays, 0.5),
        p95: percentile(delays, 0.95),
        samples: delays.length,
      },
    };
    falseAlarms[behavior] = cameraHours > 0 ? falsePositives / cameraHours : null;
    totalFalsePositives += falsePositives;
  }

  // Alerts for behaviours nobody annotated cannot be judged either way, so they
  // are surfaced rather than quietly counted as correct.
  const unannotated = firstAlerts.filter((event) => !input.annotatedBehaviors.includes(event.behavior));

  const confusion = buildPostureConfusion(allFrames);
  const caveats = [...(input.caveats ?? [])];
  if (unannotated.length) {
    caveats.push(
      `${unannotated.length} alert(s) are for behaviours this corpus does not annotate `
      + `(${[...new Set(unannotated.map((event) => event.behavior))].join(', ')}); they are excluded from precision`,
    );
  }
  if (!durationMs) caveats.push('clip duration is zero, so per-camera-hour rates are not defined');
  if (idSwitches === null) caveats.push('no ground-truth identities supplied, so ID switches were not measured');
  if (confusion === null) caveats.push('no per-frame posture truth supplied, so no confusion matrix was produced');
  if (input.groundTruth.some((truth) => truth.subject !== undefined)
      && firstAlerts.some((event) => event.trackId !== null && event.truthSubject === undefined)) {
    caveats.push('alerts without ground-truth track identity cannot match subject-specific events');
  }

  return {
    coverage: {
      clips: input.clips.size,
      frames,
      framesScored,
      framesSkipped,
      durationMs,
      cameraHours,
      byCondition,
    },
    behaviors,
    falseAlarmsPerCameraHour: {
      overall: cameraHours > 0 ? totalFalsePositives / cameraHours : null,
      ...falseAlarms,
    },
    posture: { confusion, flips: postureFlips, unstableFlips },
    tracking: { tracksCreated, idSwitches },
    caveats,
  };
}

function buildPostureConfusion(frames: readonly ReplayFrameResult[]): PostureConfusion | null {
  const labels = ['sitting', 'standing', 'unknown'] as const;
  const matrix: Record<string, Record<string, number>> = {};
  for (const actual of labels) {
    matrix[actual] = Object.fromEntries(labels.map((predicted) => [predicted, 0]));
  }
  let annotated = 0;
  for (const result of frames) {
    result.frame.people.forEach((person, index) => {
      if (person.truthPosture === undefined) return;
      // Score the stabilized label, not the raw per-frame one: the temporal vote
      // is part of production, so it is what an alert was based on.
      const predicted = result.stabilizedPostures[index];
      if (predicted === undefined) return;
      annotated += 1;
      matrix[person.truthPosture][predicted] += 1;
    });
  }
  return annotated ? matrix : null;
}
