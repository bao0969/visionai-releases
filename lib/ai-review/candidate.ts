/**
 * What the active-learning collector is allowed to say about a frame.
 *
 * The distinction this file exists to enforce: a `CandidateSample` carries a
 * *prediction*, never a label. `prediction.label` is what the production model
 * emitted; it is evidence about the model, not evidence about the world. Ground
 * truth appears only after a human answers, and only through `review`, and even
 * then it is resolved by `resolveGroundTruth` in ./export.ts rather than read
 * straight off the row.
 *
 * Nothing here trains, promotes or scores anything. A candidate is a request for
 * a human to look at a frame, plus enough provenance to know which model asked.
 */

import type { HardExampleReason } from './types.ts';

/** The reasons ./hard-example.ts has always detected, plus the ones this phase
 * adds. Every added reason is computed from a number the pipeline already has —
 * a box area, an overlap ratio, a frame-quality verdict, a count of prior
 * operator rejections. None of them is a guess, because a reason nothing can
 * measure is a reason nothing can test. */
export const CANDIDATE_REASONS = [
  'near_threshold',
  'model_disagreement',
  'transient_object',
  'abnormal_posture',
  'user_false_alarm',
  'low_confidence',
  'repeated_false_positive',
  'small_object',
  'occluded_object',
  'poor_lighting',
] as const;
export type CandidateReason = typeof CANDIDATE_REASONS[number];

/** Compile-time proof that every reason ./hard-example.ts can return is still a
 * valid candidate reason. If someone adds one there and not here, this fails to
 * typecheck rather than silently dropping samples the detector selected. */
const _hardExampleReasonsAreCandidateReasons: readonly CandidateReason[] = [] as readonly HardExampleReason[];
void _hardExampleReasonsAreCandidateReasons;

export function isCandidateReason(value: unknown): value is CandidateReason {
  return typeof value === 'string' && (CANDIDATE_REASONS as readonly string[]).includes(value);
}

/**
 * Where a candidate is in the human loop.
 *
 * - `pending`   — nobody has looked. Carries no ground truth and never exports.
 * - `accepted`  — a human confirmed the prediction was right.
 * - `rejected`  — a human said it was wrong. Wrong *about what* comes from
 *                 `correctedLabel` or the review reasons, not from the
 *                 prediction, which is the thing being rejected.
 * - `ignored`   — a human looked and declined to rule. Explicitly not `pending`:
 *                 "unreviewable" and "unreviewed" are different states, and
 *                 collapsing them puts junk back in the queue for ever.
 */
export const REVIEW_STATUSES = ['pending', 'accepted', 'rejected', 'ignored'] as const;
export type ReviewStatus = typeof REVIEW_STATUSES[number];

export function isReviewStatus(value: unknown): value is ReviewStatus {
  return typeof value === 'string' && (REVIEW_STATUSES as readonly string[]).includes(value);
}

/** Only these two are a human decision about the content of the frame.
 * `pending` cannot be set by a reviewer at all — see `applyReview`. */
export const REVIEWED_STATUSES: readonly ReviewStatus[] = Object.freeze(['accepted', 'rejected']);

export type CandidateSource = Readonly<{
  cameraId: string;
  /** How the frame reached us. Kept because a webcam frame and an RTSP frame are
   * not the same domain, and a dataset that mixes them without saying so cannot
   * be split later. */
  sourceType: 'webcam' | 'rtsp' | 'imou' | 'file' | 'unknown';
  capturedAt: string;
}>;

/** Which model said this, at which version, against which threshold.
 *
 * `modelVersion` is whatever the runtime actually computed — in this app a real
 * SHA-256 prefix of the loaded weights (see `buildObservation` in app/page.tsx).
 * It is never defaulted to a pretty string: a sample whose provenance is unknown
 * must say `unknown` so it can be excluded later, not carry a version that was
 * invented at write time. */
export type CandidatePrediction = Readonly<{
  model: string;
  modelVersion: string;
  label: string;
  confidence: number;
  threshold: number;
}>;

/** References to evidence, not the evidence itself where it is large.
 *
 * `thumbnail` is a small inline data URL and is the only pixel data the server
 * ever holds; it is subject to a byte ceiling and is the first thing retention
 * drops. Clips stay on the device that recorded them (lib/video-search/
 * local-clip-store.ts) and are referenced by id and window, so this schema can
 * carry video without this table ever storing video. */
export type CandidateEvidence = Readonly<{
  thumbnail?: string;
  clipId?: string;
  clipStartMs?: number;
  clipEndMs?: number;
}>;

export type CandidateEnvironment = Readonly<{
  frameWidth: number;
  frameHeight: number;
  cameraQuality?: string;
  posture?: 'normal' | 'abnormal' | 'unknown';
  trackId?: number | null;
}>;

export type CandidateReview = Readonly<{
  status: ReviewStatus;
  /** Free text the reviewer supplied for a correction. Trimmed and length-capped
   * at the boundary; never derived from the prediction. */
  correctedLabel?: string;
  reasons?: readonly string[];
  note?: string;
  reviewedAt?: string;
}>;

/**
 * Privacy, stated rather than assumed.
 *
 * `audioIncluded` is always false and there is no code path that sets it true:
 * this pipeline collects behaviour and object evidence, and audio is neither.
 * The field exists so a consumer can check rather than trust a README.
 *
 * `anonymized` is false because this repository has no anonymisation step. It is
 * a slot for one — a face-blur pass would set it on the samples it processed —
 * and the API refuses to accept `true` from a client precisely so the flag
 * cannot start lying before the capability exists.
 */
export type CandidatePrivacy = Readonly<{
  audioIncluded: false;
  anonymized: boolean;
}>;

export type CandidateSample = Readonly<{
  id: string;
  createdAt: string;
  source: CandidateSource;
  prediction: CandidatePrediction;
  hardExampleReasons: readonly CandidateReason[];
  /** Selector output, kept so a later phase can sample the queue by usefulness
   * instead of by arrival order. */
  priority: number;
  evidence: CandidateEvidence;
  environment: CandidateEnvironment;
  review: CandidateReview;
  privacy: CandidatePrivacy;
}>;

export type CandidateValidationError = Readonly<{ path: string; message: string }>;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** Reject a malformed candidate rather than storing a half-built one.
 *
 * Returns every problem at once: a collector that is silently dropping samples
 * is much harder to notice than one that says which field it could not fill. */
export function validateCandidateSample(sample: CandidateSample): CandidateValidationError[] {
  const errors: CandidateValidationError[] = [];
  // Deliberately not named `require`. Rolldown matches that name syntactically,
  // so a local helper called with a string literal is read as a CommonJS import
  // and the build fails trying to resolve a module named "id".
  const check = (path: string, ok: boolean, message: string) => { if (!ok) errors.push({ path, message }); };

  check('id', nonEmpty(sample.id), 'must not be empty');
  check('createdAt', validDate(sample.createdAt), 'must be an ISO timestamp');
  check('source.cameraId', nonEmpty(sample.source.cameraId), 'must not be empty');
  check('source.capturedAt', validDate(sample.source.capturedAt), 'must be an ISO timestamp');
  check('prediction.model', nonEmpty(sample.prediction.model), 'must not be empty');
  check('prediction.modelVersion', nonEmpty(sample.prediction.modelVersion), 'must not be empty');
  check('prediction.label', nonEmpty(sample.prediction.label), 'must not be empty');
  check('prediction.confidence', validScore(sample.prediction.confidence), 'must be between 0 and 1');
  check('prediction.threshold', validScore(sample.prediction.threshold), 'must be between 0 and 1');
  check('hardExampleReasons', sample.hardExampleReasons.length > 0, 'must contain at least one reason');
  check('hardExampleReasons', sample.hardExampleReasons.every(isCandidateReason), 'contains an unsupported reason');
  check('priority', Number.isFinite(sample.priority) && sample.priority >= 0, 'must be a non-negative number');
  check('review.status', isReviewStatus(sample.review.status), 'must be a known review status');
  check('privacy.audioIncluded', sample.privacy.audioIncluded === false, 'must be false');

  // A candidate that claims a human decided something must say when, and a
  // pending one must not: a reviewedAt on a pending row is how an unreviewed
  // sample later reads as reviewed.
  const reviewed = sample.review.status !== 'pending';
  if (reviewed) check('review.reviewedAt', validDate(sample.review.reviewedAt), 'is required once reviewed');
  else check('review.reviewedAt', sample.review.reviewedAt === undefined, 'must be absent while pending');

  // A corrected label only means anything on a rejection. Anywhere else it is a
  // label attached to a sample nobody rejected, which is the shape of an
  // accidental pseudo-label.
  if (sample.review.correctedLabel !== undefined) {
    check('review.correctedLabel', nonEmpty(sample.review.correctedLabel), 'must not be empty when present');
    check('review.correctedLabel', sample.review.status === 'rejected', 'is only valid on a rejected sample');
  }
  return errors;
}

/** The statuses a reviewer may set. `pending` is absent by construction: it is
 * the state a candidate is born in, not a decision anyone can make. Checked at
 * runtime too, because the type only constrains callers that typecheck and a
 * request body does not. */
export const REVIEWER_STATUSES = ['accepted', 'rejected', 'ignored'] as const;
export type ReviewerStatus = typeof REVIEWER_STATUSES[number];

export function isReviewerStatus(value: unknown): value is ReviewerStatus {
  return typeof value === 'string' && (REVIEWER_STATUSES as readonly string[]).includes(value);
}

export type ReviewDecision = Readonly<{
  status: ReviewerStatus;
  correctedLabel?: string;
  reasons?: readonly string[];
  note?: string;
  reviewedAt: string;
}>;

/**
 * Apply a human decision to a candidate.
 *
 * Three rules, each of which exists because breaking it produces training data
 * that looks reviewed and is not:
 *
 *  1. A reviewer cannot set `pending`. Un-reviewing is not a review, and a route
 *     that accepted it would let a client blank an audit trail.
 *  2. A corrected label is only accepted on a rejection, and is rejected if it
 *     merely repeats the predicted label — "wrong, and the right answer is the
 *     thing I just called wrong" is not a correction.
 *  3. Nothing is copied from `prediction` into the review. The predicted label
 *     stays exactly where it was; it never becomes the answer by default.
 */
export function applyReview(sample: CandidateSample, decision: ReviewDecision): CandidateSample {
  if (!isReviewerStatus(decision.status)) throw new TypeError('Trạng thái duyệt không hợp lệ.');
  if (!validDate(decision.reviewedAt)) throw new TypeError('Thời điểm duyệt không hợp lệ.');

  const corrected = decision.correctedLabel?.trim() ?? '';
  if (corrected && decision.status !== 'rejected') {
    throw new TypeError('Chỉ mẫu bị đánh giá sai mới được gán nhãn sửa.');
  }
  if (corrected && corrected.toLowerCase() === sample.prediction.label.trim().toLowerCase()) {
    throw new TypeError('Nhãn sửa không được trùng với nhãn mô hình đã dự đoán.');
  }
  const reasons = [...new Set((decision.reasons ?? []).map((reason) => reason.trim()).filter(Boolean))].sort();
  const note = decision.note?.trim();
  return {
    ...sample,
    review: {
      status: decision.status,
      reviewedAt: new Date(decision.reviewedAt).toISOString(),
      ...(corrected ? { correctedLabel: corrected } : {}),
      ...(reasons.length ? { reasons } : {}),
      ...(note ? { note } : {}),
    },
  };
}

/** True only for a sample a human has ruled on. `pending` and `ignored` are both
 * false, for different reasons: nobody looked, and somebody looked and declined.
 * Neither carries ground truth, and the exporter must not treat either as if it
 * did. */
export function isReviewed(sample: CandidateSample): boolean {
  return REVIEWED_STATUSES.includes(sample.review.status);
}
