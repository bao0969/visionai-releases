import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateToReviewSample, exportReviewedCandidates } from './export.ts';
import type { CandidateSample } from './candidate.ts';

const REVIEWED_AT = '2026-09-18T08:05:00.000Z';
const METADATA = { reviewerId: 'operator-1', reviewedAt: REVIEWED_AT };

function candidate(overrides: Partial<CandidateSample> = {}): CandidateSample {
  return {
    id: 'candidate-1',
    createdAt: '2026-09-18T08:00:00.000Z',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
    prediction: { model: 'knife', modelVersion: 'knife@sha256:abcd', label: 'knife', confidence: 0.54, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    evidence: { thumbnail: 'data:image/jpeg;base64,abc', clipId: 'clip-1', clipStartMs: 1_000, clipEndMs: 9_000 },
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4 },
    review: { status: 'pending' },
    privacy: { audioIncluded: false, anonymized: false },
    ...overrides,
  };
}

/** The shape a consumer of the JSONL actually reads. Spelled out rather than
 * cast loosely, so a field this test asserts on is a field the export is
 * committed to emitting. */
type ExportedRow = {
  schemaVersion: number;
  scope: string;
  datasetVersion?: string;
  candidateId: string;
  cameraId: string;
  sourceType: string;
  observedAt: string;
  prediction: { model: string; modelVersion: string; label: string; confidence: number; threshold: number };
  hardExampleReasons: string[];
  priority: number;
  review: { status: string | null; verdict: string; reasons: string[]; reviewedAt: string; reviewerId: string };
  groundTruth: { label: string; polarity: string; negativeFor?: string; source: string };
  evidence: {
    thumbnail?: string;
    thumbnailPresent: boolean;
    clipId: string | null;
    clipStartMs: number | null;
    clipEndMs: number | null;
  };
  environment: unknown;
  privacy: { audioIncluded: boolean; anonymized: boolean };
};

function rows(result: ReturnType<typeof exportReviewedCandidates>): ExportedRow[] {
  return result.jsonl.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as ExportedRow);
}

test('a pending candidate is never mapped to a review sample', () => {
  assert.equal(candidateToReviewSample(candidate()), null);
});

test('an ignored candidate is never mapped to a review sample', () => {
  // Looked at and declined is not a ruling about what is in the frame.
  assert.equal(candidateToReviewSample(candidate({ review: { status: 'ignored', reviewedAt: REVIEWED_AT } })), null);
});

test('pending candidates never reach the export, whatever else is in the queue', () => {
  const result = exportReviewedCandidates([
    candidate({ id: 'pending-1' }),
    candidate({ id: 'pending-2' }),
    candidate({ id: 'accepted-1', review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], METADATA);
  assert.equal(result.exported, 1);
  assert.equal(result.skipped.pending, 2);
  assert.deepEqual(rows(result).map((row) => row.candidateId), ['accepted-1']);
});

test('ignored candidates never reach the export either', () => {
  const result = exportReviewedCandidates([
    candidate({ id: 'ignored-1', review: { status: 'ignored', reviewedAt: REVIEWED_AT } }),
  ], METADATA);
  assert.equal(result.exported, 0);
  assert.equal(result.skipped.ignored, 1);
  assert.equal(result.jsonl, '');
});

test('an accepted candidate exports the predicted label as confirmed ground truth', () => {
  const result = exportReviewedCandidates([
    candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], METADATA);
  const [row] = rows(result);
  assert.equal(row.groundTruth.label, 'knife');
  assert.equal(row.groundTruth.polarity, 'positive');
  assert.equal(row.groundTruth.source, 'confirmed_prediction');
  // The prediction is still reported separately, so a consumer can tell what the
  // model said from what the human confirmed.
  assert.equal(row.prediction.label, 'knife');
  assert.equal(row.prediction.confidence, 0.54);
  assert.equal(row.review.verdict, 'correct');
});

test('a rejected candidate never exports the label it rejected', () => {
  const result = exportReviewedCandidates([
    candidate({
      review: { status: 'rejected', reviewedAt: REVIEWED_AT, reasons: ['false_positive'] },
    }),
  ], METADATA);
  const [row] = rows(result);
  assert.equal(row.groundTruth.polarity, 'negative');
  assert.equal(row.groundTruth.label, '', 'a negative sample asserts an absence and has no label');
  assert.equal(row.groundTruth.negativeFor, 'knife');
  assert.equal(row.groundTruth.source, 'confirmed_false_positive');
});

test('a corrected label becomes the ground truth, the prediction does not', () => {
  const result = exportReviewedCandidates([
    candidate({ review: { status: 'rejected', reviewedAt: REVIEWED_AT, correctedLabel: 'phone' } }),
  ], METADATA);
  const [row] = rows(result);
  assert.equal(row.groundTruth.label, 'phone');
  assert.equal(row.groundTruth.polarity, 'positive');
  assert.equal(row.groundTruth.source, 'corrected_label');
  assert.equal(row.prediction.label, 'knife');
});

test('a bare rejection has no ground truth and goes to the follow-up queue', () => {
  // "Wrong" without "wrong how" does not say what the frame contains. Guessing
  // false_positive here would assert an absence the operator never claimed.
  const result = exportReviewedCandidates([
    candidate({ review: { status: 'rejected', reviewedAt: REVIEWED_AT } }),
  ], METADATA);
  assert.equal(result.exported, 0);
  assert.equal(result.skipped.no_ground_truth, 1);
  assert.equal(result.reviewQueue.length, 1);
  assert.equal(result.reviewQueue[0].eventId, 'candidate-1');
});

test('provenance travels with every row', () => {
  const result = exportReviewedCandidates([
    candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], { ...METADATA, datasetVersion: 'active-learning-phase-1' });
  const [row] = rows(result);
  assert.equal(row.prediction.model, 'knife');
  assert.equal(row.prediction.modelVersion, 'knife@sha256:abcd');
  assert.equal(row.prediction.threshold, 0.45);
  assert.equal(row.datasetVersion, 'active-learning-phase-1');
  assert.deepEqual(row.hardExampleReasons, ['near_threshold']);
  assert.equal(row.review.reviewerId, 'operator-1');
});

test('evidence is referenced, and the inline image is opt-out', () => {
  const included = exportReviewedCandidates([
    candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], { ...METADATA, includeEvidence: true });
  assert.equal(rows(included)[0].evidence.thumbnail, 'data:image/jpeg;base64,abc');
  assert.equal(rows(included)[0].evidence.clipId, 'clip-1');

  const excluded = exportReviewedCandidates([
    candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], { ...METADATA, includeEvidence: false });
  assert.equal(rows(excluded)[0].evidence.thumbnail, undefined);
  // The reference survives either way, so a metadata-only export is still
  // joinable back to the frame.
  assert.equal(rows(excluded)[0].evidence.thumbnailPresent, true);
  assert.equal(rows(excluded)[0].evidence.clipId, 'clip-1');
});

test('every row states the privacy position rather than leaving it assumed', () => {
  const result = exportReviewedCandidates([
    candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
  ], METADATA);
  const [row] = rows(result);
  assert.equal(row.privacy.audioIncluded, false);
  // False because no anonymisation step exists in this repository. A row must
  // not claim a capability that has not been built.
  assert.equal(row.privacy.anonymized, false);
});

test('an empty export is an empty string, not a stray newline', () => {
  const result = exportReviewedCandidates([], METADATA);
  assert.equal(result.jsonl, '');
  assert.equal(result.exported, 0);
});

test('every emitted line is valid JSON on its own', () => {
  const result = exportReviewedCandidates([
    candidate({ id: 'a', review: { status: 'accepted', reviewedAt: REVIEWED_AT } }),
    candidate({ id: 'b', review: { status: 'rejected', reviewedAt: REVIEWED_AT, correctedLabel: 'phone' } }),
  ], METADATA);
  const lines = result.jsonl.split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
  assert.ok(result.jsonl.endsWith('\n'));
});
