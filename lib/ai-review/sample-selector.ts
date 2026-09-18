/**
 * Decide whether one prediction is worth a human's time.
 *
 * This is the whole point of active learning: a camera produces tens of
 * thousands of frames an hour, almost all of which teach nothing. Storing them
 * all is not a dataset, it is a disk bill. What is worth keeping is the frames
 * where the model is unsure, where two models disagree, where the object is at
 * the edge of what the model was trained on, or where a human has already said
 * the model was wrong.
 *
 * Pure and deterministic on purpose. Nothing here reads a clock, a database, a
 * ref or the DOM: the same input returns the same output, so the policy can be
 * tested exhaustively instead of observed in production. Time-based suppression
 * lives in ./collection-policy.ts, which is where the state is.
 *
 * It also never captures anything. It returns a verdict; the caller does the
 * expensive work (JPEG encode, clip cut, network write) only if the verdict is
 * yes. Encoding first and deciding second is how a dataset collector becomes a
 * frame-rate problem.
 */

import type { CandidateReason } from './candidate.ts';

/** What the selector needs, all of it already computed by the production
 * pipeline this frame. Every optional field is optional because some models and
 * some sources genuinely do not have it — absent means "not measured", and an
 * unmeasured signal never contributes a reason. */
export type SelectorSignals = Readonly<{
  /** Predicted label and how sure the production model was. */
  label: string;
  confidence: number;
  /** The decision threshold this label was compared against. */
  threshold: number;
  /** Labels every model produced for this same object/track this frame. Two or
   * more distinct values is disagreement. */
  modelLabels?: readonly string[];
  /** The object appeared and vanished inside the confirmation window — the
   * pipeline's existing notion of a flicker. */
  transient?: boolean;
  posture?: 'normal' | 'abnormal' | 'unknown';
  /** An operator rejected an alert this prediction belongs to.
   *
   * "Belongs to" is as precise as the data allows: same camera, same detection
   * group, and recent enough to be the same mistake (see
   * `sameIncidentWindowMs` in lib/ai-review/feedback-signals.ts). A candidate is
   * a detection rather than an alert, so there is no exact event to match on,
   * and claiming otherwise would overstate what the join proves. */
  operatorFalseAlarm?: boolean;
  /** How many times an operator has rejected this camera+group recently.
   * Counted by the caller from stored feedback, not guessed. */
  recentFalseAlarms?: number;
  /** Box area as a fraction of frame area. The knife model's benchmark contains
   * zero small/far instances (reports/knife-model-benchmark.md), so a small box
   * is exactly the case no measurement covers. */
  objectAreaRatio?: number;
  /** Fraction of the object's box covered by another box, in [0,1]. */
  occlusionRatio?: number;
  /** The frame-quality verdict from app/behavior.ts. */
  frameQuality?: 'ok' | 'too-dark' | 'overexposed' | 'obstructed';
}>;

export type SelectorOptions = Readonly<{
  /** How close to the threshold still counts as "the model nearly flipped". */
  thresholdMargin: number;
  /** At or below this, the model is unsure in absolute terms regardless of where
   * the threshold sits. */
  lowConfidenceCeiling: number;
  /** Rejections of this camera+label before the pattern itself is the reason. */
  repeatedFalseAlarmCount: number;
  /** Box-area fraction at or below which the object is outside the benchmarked
   * size range. */
  smallObjectAreaRatio: number;
  /** Coverage by another box at or above which the object is occluded. */
  occlusionRatio: number;
}>;

export const DEFAULT_SELECTOR_OPTIONS: SelectorOptions = Object.freeze({
  thresholdMargin: 0.08,
  lowConfidenceCeiling: 0.35,
  repeatedFalseAlarmCount: 2,
  smallObjectAreaRatio: 0.004,
  occlusionRatio: 0.5,
});

/**
 * How much a reason is worth, used only to order the review queue.
 *
 * These are not probabilities and they are not accuracy claims. They are an
 * ordering: a human with ten minutes should see the frames an operator already
 * disputed before the frames that were merely dim. Nothing downstream may read
 * a priority as a confidence.
 */
const REASON_WEIGHT: Readonly<Record<CandidateReason, number>> = Object.freeze({
  user_false_alarm: 5,
  repeated_false_positive: 4,
  model_disagreement: 4,
  near_threshold: 3,
  low_confidence: 3,
  small_object: 2,
  occluded_object: 2,
  abnormal_posture: 2,
  transient_object: 1,
  poor_lighting: 1,
});

export type SelectionVerdict = Readonly<{
  shouldCollect: boolean;
  reasons: readonly CandidateReason[];
  /** Sum of the weights of the reasons that fired. Zero when none did. */
  priority: number;
}>;

const NO_SELECTION: SelectionVerdict = Object.freeze({ shouldCollect: false, reasons: Object.freeze([]), priority: 0 });

function finite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Detect every reason this prediction is hard, in a fixed order.
 *
 * The order is part of the contract: reasons are stored, compared and
 * de-duplicated as a set, and a stable order means two samples with the same
 * reasons serialize identically. Sorting by weight instead would reorder stored
 * rows whenever a weight changed.
 */
export function selectSample(
  signals: SelectorSignals,
  options: Partial<SelectorOptions> = {},
): SelectionVerdict {
  const settings = { ...DEFAULT_SELECTOR_OPTIONS, ...options };

  // A prediction with no usable score cannot be graded against a threshold, and
  // inventing a reason for it would put unmeasurable rows in the dataset.
  if (!finite(signals.confidence) || !finite(signals.threshold)) return NO_SELECTION;
  if (!signals.label.trim()) return NO_SELECTION;

  const reasons: CandidateReason[] = [];

  if (Math.abs(signals.confidence - signals.threshold) <= settings.thresholdMargin) {
    reasons.push('near_threshold');
  }
  // Separate from near_threshold on purpose. A model at 0.30 against a 0.28
  // threshold is both unsure *and* borderline, and those are two different
  // things to fix; a model at 0.30 against a 0.90 threshold is only unsure.
  if (signals.confidence <= settings.lowConfidenceCeiling) reasons.push('low_confidence');

  if (new Set(signals.modelLabels ?? []).size > 1) reasons.push('model_disagreement');
  if (signals.transient === true) reasons.push('transient_object');
  if (signals.posture === 'abnormal') reasons.push('abnormal_posture');
  if (signals.operatorFalseAlarm === true) reasons.push('user_false_alarm');
  if (finite(signals.recentFalseAlarms) && signals.recentFalseAlarms >= settings.repeatedFalseAlarmCount) {
    reasons.push('repeated_false_positive');
  }
  // Strictly positive: a zero-area box is a bug in the detector, not a small
  // object, and collecting it teaches the model nothing.
  if (finite(signals.objectAreaRatio) && signals.objectAreaRatio > 0
    && signals.objectAreaRatio <= settings.smallObjectAreaRatio) {
    reasons.push('small_object');
  }
  if (finite(signals.occlusionRatio) && signals.occlusionRatio >= settings.occlusionRatio) {
    reasons.push('occluded_object');
  }
  if (signals.frameQuality === 'too-dark' || signals.frameQuality === 'overexposed') {
    reasons.push('poor_lighting');
  }

  if (!reasons.length) return NO_SELECTION;
  return {
    shouldCollect: true,
    reasons: Object.freeze(reasons),
    priority: reasons.reduce((total, reason) => total + REASON_WEIGHT[reason], 0),
  };
}

/** Exported so the review UI can order and explain a queue with the same numbers
 * the selector used, rather than a second copy that drifts. */
export function reasonWeight(reason: CandidateReason): number {
  return REASON_WEIGHT[reason];
}
