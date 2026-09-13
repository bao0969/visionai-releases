import { createHash } from 'node:crypto';
import { detectHardExampleReasons } from './hard-example.ts';
import { FEEDBACK_REASONS, type ReviewFeedback, type ReviewSample } from './types.ts';

export type ValidationError = Readonly<{ path: string; message: string }>;
export type ReviewMetadata = Readonly<{ reviewerId: string; reviewedAt: string }>;
export type ReviewRecord = ReviewSample & ReviewMetadata & Readonly<{
  id: string;
  feedback: ReviewFeedback;
  hardExampleReasons: ReturnType<typeof detectHardExampleReasons>;
}>;
/** Why this row is safe to train on. There is no fourth value: a review that
 * does not resolve to one of these does not resolve to a label at all. */
export type GroundTruthSource =
  // Operator confirmed the prediction, so the predicted label IS the truth.
  | 'confirmed_prediction'
  // Operator supplied the label that should have been produced.
  | 'corrected_label'
  // Operator confirmed nothing of that class is present here.
  | 'confirmed_false_positive';

export type TrainingSample = ReviewRecord & Readonly<{
  /** Empty for negative samples, which assert an absence and have no label. */
  trainingLabel: string;
  polarity: 'positive' | 'negative';
  /** Set on negative samples: the label this frame must NOT produce. */
  negativeFor?: string;
  groundTruthSource: GroundTruthSource;
}>;

export type ReviewQueueItem = Readonly<{
  eventId: string;
  cameraId: string;
  observedAt: string;
  predictedLabel: string;
  verdict: ReviewFeedback['verdict'];
  reasons: readonly string[];
  reason: string;
}>;

/** Reasons that, on their own, establish that nothing of the predicted class is
 * present. Anything else ("the class was wrong", "occluded", "bad image") says
 * the prediction was unusable without saying what the truth was. */
const NEGATIVE_REASONS = new Set(['false_positive', 'false_alarm']);

function nonEmpty(value: string) { return value.trim().length > 0; }
function validScore(value: number) { return Number.isFinite(value) && value >= 0 && value <= 1; }
function validDate(value: string) { return Number.isFinite(Date.parse(value)); }

export function validateReviewSample(sample: ReviewSample): ValidationError[] {
  const errors: ValidationError[] = [];
  const requireText = (path: string, value: string) => { if (!nonEmpty(value)) errors.push({ path, message: 'must not be empty' }); };
  requireText('eventId', sample.eventId);
  requireText('cameraId', sample.cameraId);
  if (!validDate(sample.observedAt)) errors.push({ path: 'observedAt', message: 'must be an ISO timestamp' });
  requireText('model.name', sample.model.name);
  requireText('model.version', sample.model.version);
  requireText('prediction.label', sample.prediction.label);
  if (!validScore(sample.prediction.confidence)) errors.push({ path: 'prediction.confidence', message: 'must be between 0 and 1' });
  if (!validScore(sample.prediction.threshold)) errors.push({ path: 'prediction.threshold', message: 'must be between 0 and 1' });
  if (sample.feedback && sample.feedback.reasons.length === 0) errors.push({ path: 'feedback.reasons', message: 'must contain at least one reason' });
  if (sample.feedback?.reasons.some((reason) => !FEEDBACK_REASONS.includes(reason))) {
    errors.push({ path: 'feedback.reasons', message: 'contains an unsupported reason' });
  }
  if (sample.feedback?.reasons.includes('wrong_label') && !nonEmpty(sample.feedback.correctedLabel ?? '')) {
    errors.push({ path: 'feedback.correctedLabel', message: 'is required for a wrong label' });
  }
  return errors;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

export function createReviewRecord(sample: ReviewSample, metadata: ReviewMetadata): ReviewRecord {
  const errors = validateReviewSample(sample);
  if (!sample.feedback) errors.push({ path: 'feedback', message: 'is required' });
  if (!nonEmpty(metadata.reviewerId)) errors.push({ path: 'reviewerId', message: 'must not be empty' });
  if (!validDate(metadata.reviewedAt)) errors.push({ path: 'reviewedAt', message: 'must be an ISO timestamp' });
  if (errors.length) throw new TypeError(`Invalid review: ${errors.map(({ path, message }) => `${path} ${message}`).join('; ')}`);
  const feedback = {
    ...sample.feedback!,
    reasons: [...new Set(sample.feedback!.reasons)].sort(),
    ...(sample.feedback!.note === undefined ? {} : { note: sample.feedback!.note.trim() }),
    ...(sample.feedback!.correctedLabel === undefined ? {} : { correctedLabel: sample.feedback!.correctedLabel.trim() }),
  };
  const normalized = { ...sample, feedback, reviewerId: metadata.reviewerId.trim(), reviewedAt: new Date(metadata.reviewedAt).toISOString() };
  const id = `review_${createHash('sha256').update(canonical(normalized)).digest('hex').slice(0, 16)}`;
  return { ...normalized, id, hardExampleReasons: detectHardExampleReasons({ ...sample, feedback }) };
}

/** Resolve a review into ground truth, or explain why it has none.
 *
 * The previous version fell back to `prediction.label` whenever
 * `correctedLabel` was absent. A "wrong / false_positive" review on a knife
 * alert therefore exported `trainingLabel: 'knife'` — a positive assertion that
 * the frame contains the exact thing the operator had just rejected, which
 * trains the false positive straight back in. A rejected prediction is never
 * its own label. */
function resolveGroundTruth(
  sample: ReviewSample & { feedback: ReviewFeedback },
):
  | Readonly<{ ok: true; trainingLabel: string; polarity: 'positive' | 'negative'; negativeFor?: string; groundTruthSource: GroundTruthSource }>
  | Readonly<{ ok: false; reason: string }> {
  const { feedback, prediction } = sample;
  const corrected = feedback.correctedLabel?.trim() ?? '';
  if (corrected) {
    return { ok: true, trainingLabel: corrected, polarity: 'positive', groundTruthSource: 'corrected_label' };
  }
  if (feedback.verdict === 'correct') {
    return {
      ok: true,
      trainingLabel: prediction.label.trim(),
      polarity: 'positive',
      groundTruthSource: 'confirmed_prediction',
    };
  }
  if (feedback.reasons.some((reason) => NEGATIVE_REASONS.has(reason))) {
    return {
      ok: true,
      trainingLabel: '',
      polarity: 'negative',
      negativeFor: prediction.label.trim(),
      groundTruthSource: 'confirmed_false_positive',
    };
  }
  return {
    ok: false,
    reason: `rejected prediction without ground truth: verdict "${feedback.verdict}" with reasons [${feedback.reasons.join(', ')}] and no correctedLabel`,
  };
}

/** Split reviews into rows that carry ground truth and rows that still need a
 * human decision. Nothing is ever promoted to "verified" to fill the gap. */
export function partitionReviewSamples(
  samples: readonly ReviewSample[],
  metadata: ReviewMetadata,
): { training: TrainingSample[]; reviewQueue: ReviewQueueItem[] } {
  const training: TrainingSample[] = [];
  const reviewQueue: ReviewQueueItem[] = [];
  for (const sample of samples) {
    if (!sample.feedback) continue;
    if (sample.feedback.verdict === 'unsure') {
      reviewQueue.push(queueItem(sample, sample.feedback, 'operator was unsure; no ground truth to train on'));
      continue;
    }
    const resolved = resolveGroundTruth({ ...sample, feedback: sample.feedback });
    if (!resolved.ok) {
      reviewQueue.push(queueItem(sample, sample.feedback, resolved.reason));
      continue;
    }
    const record = createReviewRecord(sample, metadata);
    training.push({
      ...record,
      trainingLabel: resolved.trainingLabel,
      polarity: resolved.polarity,
      ...(resolved.negativeFor === undefined ? {} : { negativeFor: resolved.negativeFor }),
      groundTruthSource: resolved.groundTruthSource,
    });
  }
  return { training, reviewQueue };
}

function queueItem(sample: ReviewSample, feedback: ReviewFeedback, reason: string): ReviewQueueItem {
  return {
    eventId: sample.eventId,
    cameraId: sample.cameraId,
    observedAt: sample.observedAt,
    predictedLabel: sample.prediction.label,
    verdict: feedback.verdict,
    reasons: [...feedback.reasons],
    reason,
  };
}

export function exportTrainingSamples(samples: readonly ReviewSample[], metadata: ReviewMetadata): TrainingSample[] {
  return partitionReviewSamples(samples, metadata).training;
}
