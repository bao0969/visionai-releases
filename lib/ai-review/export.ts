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
export type TrainingSample = ReviewRecord & Readonly<{ trainingLabel: string }>;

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

export function exportTrainingSamples(samples: readonly ReviewSample[], metadata: ReviewMetadata): TrainingSample[] {
  return samples
    .filter((sample): sample is ReviewSample & { feedback: ReviewFeedback } => Boolean(sample.feedback && sample.feedback.verdict !== 'unsure'))
    .map((sample) => {
      const record = createReviewRecord(sample, metadata);
      return { ...record, trainingLabel: sample.feedback.correctedLabel?.trim() || sample.prediction.label.trim() };
    });
}
