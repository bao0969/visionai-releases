import { createHash } from 'node:crypto';
import { detectHardExampleReasons } from './hard-example.ts';
import type { CandidateSample } from './candidate.ts';
import { FEEDBACK_REASONS, type FeedbackReason, type ReviewFeedback, type ReviewSample, type ReviewSignals } from './types.ts';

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

/* ---------------------------------------------------------------------------
 * Active-learning candidates
 *
 * Candidates arrive from ./candidate.ts and leave through exactly the same
 * ground-truth resolution as everything else in this file. That is the reason
 * this lives here rather than in a module of its own: `resolveGroundTruth` is
 * the one place that decides what a review is allowed to assert, and a second
 * exporter would be a second answer to that question.
 * ------------------------------------------------------------------------ */

export type CandidateExportMetadata = ReviewMetadata & Readonly<{
  /** Included on every row so a consumer can drop a whole export if the
   * collector that produced it is later found to have been misconfigured. */
  datasetVersion?: string;
  /** Whether the inline thumbnail travels with the row. Off for a metadata-only
   * export; on when the file is meant to be trainable. */
  includeEvidence?: boolean;
}>;

/** Why a candidate produced no exportable row. Reported rather than dropped
 * silently, because "the export is smaller than the queue" is a question an
 * operator will ask and a count is the answer. */
export type CandidateSkipReason = 'pending' | 'ignored' | 'no_ground_truth';

export type CandidateExport = Readonly<{
  jsonl: string;
  exported: number;
  skipped: Readonly<Record<CandidateSkipReason, number>>;
  /** Candidates that were reviewed but whose review does not resolve to a label,
   * carried through so the UI can ask the reviewer the follow-up question. */
  reviewQueue: readonly ReviewQueueItem[];
}>;

/**
 * Turn one candidate into the review shape the rest of this file understands.
 *
 * Returns null for anything that is not a human ruling. `pending` has not been
 * looked at; `ignored` was looked at and declined. Neither is ground truth, and
 * mapping either into a `ReviewSample` — even with a cautious verdict — puts it
 * one refactor away from being exported as one.
 *
 * The feedback reasons are the reviewer's own words where they gave any. Where
 * they did not, the only reason attached is one that is true by construction:
 * `confirmed_correct` for an acceptance, `wrong_class` for a rejection that came
 * with a replacement label. A bare rejection gets no reason at all, so it fails
 * `resolveGroundTruth` and lands in the review queue — which is correct. "Wrong"
 * without "wrong how" does not say what the frame contains.
 */
export function candidateToReviewSample(candidate: CandidateSample): ReviewSample | null {
  if (candidate.review.status !== 'accepted' && candidate.review.status !== 'rejected') return null;
  const supplied = (candidate.review.reasons ?? [])
    .filter((reason): reason is FeedbackReason => FEEDBACK_REASONS.includes(reason as FeedbackReason));
  const corrected = candidate.review.correctedLabel?.trim() ?? '';
  const reasons: FeedbackReason[] = supplied.length
    ? [...new Set(supplied)]
    : candidate.review.status === 'accepted'
      ? ['confirmed_correct']
      : corrected ? ['wrong_class'] : [];

  return {
    eventId: candidate.id,
    cameraId: candidate.source.cameraId,
    observedAt: candidate.source.capturedAt,
    model: { name: candidate.prediction.model, version: candidate.prediction.modelVersion },
    prediction: {
      label: candidate.prediction.label,
      confidence: candidate.prediction.confidence,
      threshold: candidate.prediction.threshold,
    },
    ...(candidate.environment.posture
      ? { signals: { posture: candidate.environment.posture } as ReviewSignals }
      : {}),
    feedback: {
      verdict: candidate.review.status === 'accepted' ? 'correct' : 'wrong',
      reasons,
      ...(candidate.review.note ? { note: candidate.review.note } : {}),
      // Only ever what the reviewer typed. Never `prediction.label`: a default
      // here is precisely how a rejected prediction becomes its own label.
      ...(corrected ? { correctedLabel: corrected } : {}),
    },
  };
}

/**
 * Export the reviewed candidates as JSONL, one sample per line.
 *
 * What a line does and does not contain is the contract:
 *
 *  - `prediction` is what the model said. It is never the answer.
 *  - `groundTruth` exists only when a human ruling resolves to one, and it names
 *    which of the three sources it came from, so a consumer can filter to, say,
 *    corrected labels only.
 *  - `polarity: "negative"` rows assert an absence and carry an empty label,
 *    with `negativeFor` naming the class that must not fire. They are not
 *    positives with a blank label.
 *  - `pending` and `ignored` candidates never appear, at all, in any form.
 */
export function exportReviewedCandidates(
  candidates: readonly CandidateSample[],
  metadata: CandidateExportMetadata,
): CandidateExport {
  const skipped: Record<CandidateSkipReason, number> = { pending: 0, ignored: 0, no_ground_truth: 0 };
  const reviewable: CandidateSample[] = [];
  const samples: ReviewSample[] = [];

  for (const candidate of candidates) {
    if (candidate.review.status === 'pending') { skipped.pending += 1; continue; }
    if (candidate.review.status === 'ignored') { skipped.ignored += 1; continue; }
    const sample = candidateToReviewSample(candidate);
    if (!sample) { skipped.ignored += 1; continue; }
    reviewable.push(candidate);
    samples.push(sample);
  }

  const { training, reviewQueue } = partitionReviewSamples(samples, metadata);
  skipped.no_ground_truth = reviewQueue.length;
  const byId = new Map(reviewable.map((candidate) => [candidate.id, candidate]));

  const lines = training.map((row) => {
    const candidate = byId.get(row.eventId);
    return JSON.stringify({
      schemaVersion: 1,
      scope: 'ai_review_candidate',
      ...(metadata.datasetVersion ? { datasetVersion: metadata.datasetVersion } : {}),
      candidateId: row.eventId,
      cameraId: row.cameraId,
      sourceType: candidate?.source.sourceType ?? 'unknown',
      observedAt: row.observedAt,
      prediction: {
        model: row.model.name,
        modelVersion: row.model.version,
        label: row.prediction.label,
        confidence: row.prediction.confidence,
        threshold: row.prediction.threshold,
      },
      hardExampleReasons: candidate ? [...candidate.hardExampleReasons] : [],
      priority: candidate?.priority ?? 0,
      review: {
        status: candidate?.review.status ?? null,
        verdict: row.feedback.verdict,
        reasons: [...row.feedback.reasons],
        reviewedAt: row.reviewedAt,
        reviewerId: row.reviewerId,
      },
      groundTruth: {
        label: row.trainingLabel,
        polarity: row.polarity,
        ...(row.negativeFor === undefined ? {} : { negativeFor: row.negativeFor }),
        source: row.groundTruthSource,
      },
      evidence: {
        ...(metadata.includeEvidence && candidate?.evidence.thumbnail
          ? { thumbnail: candidate.evidence.thumbnail }
          : {}),
        thumbnailPresent: Boolean(candidate?.evidence.thumbnail),
        clipId: candidate?.evidence.clipId ?? null,
        clipStartMs: candidate?.evidence.clipStartMs ?? null,
        clipEndMs: candidate?.evidence.clipEndMs ?? null,
      },
      environment: candidate?.environment ?? null,
      privacy: candidate?.privacy ?? { audioIncluded: false, anonymized: false },
    });
  });

  return {
    jsonl: lines.join('\n') + (lines.length ? '\n' : ''),
    exported: lines.length,
    skipped,
    reviewQueue,
  };
}
