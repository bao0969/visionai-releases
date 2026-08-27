import type { HardExampleReason, ReviewSample } from './types.ts';

export function detectHardExampleReasons(
  sample: ReviewSample,
  options: Readonly<{ thresholdMargin?: number }> = {},
): HardExampleReason[] {
  const margin = options.thresholdMargin ?? 0.05;
  const reasons: HardExampleReason[] = [];
  if (Math.abs(sample.prediction.confidence - sample.prediction.threshold) <= margin) reasons.push('near_threshold');
  if (new Set(sample.signals?.modelLabels ?? []).size > 1) reasons.push('model_disagreement');
  if (sample.signals?.transient) reasons.push('transient_object');
  if (sample.signals?.posture === 'abnormal') reasons.push('abnormal_posture');
  if (sample.feedback?.reasons.includes('false_alarm')) reasons.push('user_false_alarm');
  return reasons;
}
