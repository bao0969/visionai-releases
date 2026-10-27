import { exportReviewedCandidates } from './candidate-store.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeCandidateStoreForTests,
  countCandidatesByStatus,
  getCandidate,
  insertCandidate,
  listCandidates,
  saveCandidateReview,
  thumbnailWithinLimit,
  type CandidateInsert,
} from './candidate-store.ts';
import { applyReview, type CandidateSample } from './candidate.ts';

const REVIEWED_AT = '2026-09-18T08:05:00.000Z';

/** Point the store at an in-memory database and make sure nothing in the
 * environment turns on the fail-closed remote path. */
async function withStore(run: () => Promise<void>, environment: Record<string, string> = {}) {
  const original = {
    filename: process.env.VISIONAI_AI_REVIEW_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
    limit: process.env.AI_REVIEW_CANDIDATE_LIMIT,
    thumbnails: process.env.AI_REVIEW_THUMBNAIL_LIMIT,
    bytes: process.env.AI_REVIEW_THUMBNAIL_MAX_BYTES,
  };
  process.env.VISIONAI_AI_REVIEW_DB = ':memory:';
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.AI_REVIEW_CANDIDATE_LIMIT;
  delete process.env.AI_REVIEW_THUMBNAIL_LIMIT;
  delete process.env.AI_REVIEW_THUMBNAIL_MAX_BYTES;
  for (const [key, value] of Object.entries(environment)) process.env[key] = value;
  closeCandidateStoreForTests();
  try {
    await run();
  } finally {
    closeCandidateStoreForTests();
    for (const [key, value] of Object.entries(original)) {
      const name = {
        filename: 'VISIONAI_AI_REVIEW_DB', vercel: 'VERCEL', url: 'TURSO_DATABASE_URL',
        token: 'TURSO_AUTH_TOKEN', limit: 'AI_REVIEW_CANDIDATE_LIMIT',
        thumbnails: 'AI_REVIEW_THUMBNAIL_LIMIT', bytes: 'AI_REVIEW_THUMBNAIL_MAX_BYTES',
      }[key] as string;
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

function insert(overrides: Partial<CandidateInsert> = {}): CandidateInsert {
  return {
    id: 'candidate-1',
    createdAt: '2026-09-18T08:00:00.000Z',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
    prediction: { model: 'knife', modelVersion: 'knife@sha256:abcd', label: 'knife', confidence: 0.54, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    evidence: { thumbnail: 'data:image/jpeg;base64,abc' },
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4 },
    privacy: { audioIncluded: false, anonymized: false },
    ...overrides,
  };
}

test('dataset export includes every reviewed row beyond the 200-row UI cap', async () => {
  await withStore(async () => {
    for (let index = 0; index < 250; index += 1) {
      const stored = await insertCandidate(insert({ id: `reviewed-${index}` }));
      assert.ok(stored);
      await saveCandidateReview(applyReview(stored, { status: 'accepted', reviewedAt: REVIEWED_AT }));
    }
    assert.equal((await listCandidates({ status: 'accepted', limit: 5000 })).length, 200);
    const complete = await exportReviewedCandidates();
    assert.equal(complete.candidates.length, 250);
    assert.equal(complete.total, 250);
    assert.equal(complete.complete, true);
    const partial = await exportReviewedCandidates(210);
    assert.equal(partial.candidates.length, 210);
    assert.equal(partial.total, 250);
    assert.equal(partial.complete, false);
  });
});

test('a stored candidate is born pending and round-trips intact', async () => {
  await withStore(async () => {
    const stored = await insertCandidate(insert());
    assert.ok(stored);
    assert.equal(stored.review.status, 'pending');
    assert.equal(stored.review.reviewedAt, undefined);
    assert.equal(stored.prediction.label, 'knife');
    assert.equal(stored.prediction.modelVersion, 'knife@sha256:abcd');
    assert.deepEqual([...stored.hardExampleReasons], ['near_threshold']);
    assert.equal(stored.environment.trackId, 4);
    assert.equal(stored.privacy.audioIncluded, false);
    assert.equal(stored.privacy.anonymized, false);
  });
});

test('two writers sharing a dedup key produce one row', async () => {
  await withStore(async () => {
    const first = await insertCandidate(insert({ id: 'a', dedupKey: 'camera-1|knife|bucket-1' }));
    const second = await insertCandidate(insert({ id: 'b', dedupKey: 'camera-1|knife|bucket-1' }));
    assert.ok(first);
    assert.ok(second, 'the loser must still be told which row represents this moment');
    // The loser reads back the winner rather than getting an error to interpret.
    assert.equal(second.id, 'a');
    assert.equal((await listCandidates({ limit: 50 })).length, 1);
  });
});

test('different dedup keys are different samples', async () => {
  await withStore(async () => {
    await insertCandidate(insert({ id: 'a', dedupKey: 'key-1' }));
    await insertCandidate(insert({ id: 'b', dedupKey: 'key-2' }));
    assert.equal((await listCandidates({ limit: 50 })).length, 2);
  });
});

test('the row cap bounds the table', async () => {
  await withStore(async () => {
    for (let index = 0; index < 8; index += 1) {
      await insertCandidate(insert({
        id: `candidate-${index}`,
        createdAt: new Date(Date.parse('2026-09-18T08:00:00.000Z') + index * 1_000).toISOString(),
        dedupKey: `key-${index}`,
      }));
    }
    const stored = await listCandidates({ limit: 100 });
    assert.equal(stored.length, 3, 'retention must keep only the newest rows');
    // Newest wins.
    assert.deepEqual(stored.map((row) => row.id), ['candidate-7', 'candidate-6', 'candidate-5']);
  }, { AI_REVIEW_CANDIDATE_LIMIT: '3' });
});

test('thumbnails are dropped from older rows before the rows themselves', async () => {
  await withStore(async () => {
    for (let index = 0; index < 4; index += 1) {
      await insertCandidate(insert({
        id: `candidate-${index}`,
        createdAt: new Date(Date.parse('2026-09-18T08:00:00.000Z') + index * 1_000).toISOString(),
        dedupKey: `key-${index}`,
      }));
    }
    const stored = await listCandidates({ limit: 100 });
    assert.equal(stored.length, 4, 'the records survive');
    const withThumbnails = stored.filter((row) => row.evidence.thumbnail);
    assert.equal(withThumbnails.length, 1, 'only the newest keeps its pixels');
    assert.equal(withThumbnails[0].id, 'candidate-3');
  }, { AI_REVIEW_CANDIDATE_LIMIT: '10', AI_REVIEW_THUMBNAIL_LIMIT: '1' });
});

test('an oversized thumbnail is dropped and the sample is kept', async () => {
  await withStore(async () => {
    const stored = await insertCandidate(insert({
      evidence: { thumbnail: `data:image/jpeg;base64,${'a'.repeat(4_000)}` },
    }));
    assert.ok(stored, 'the record is what matters; the image is what costs');
    assert.equal(stored.evidence.thumbnail, undefined);
  }, { AI_REVIEW_THUMBNAIL_MAX_BYTES: '1000' });
});

test('thumbnailWithinLimit measures bytes, not characters', () => {
  assert.equal(thumbnailWithinLimit(undefined, 100), null);
  assert.equal(thumbnailWithinLimit('abc', 100), 'abc');
  assert.equal(thumbnailWithinLimit('a'.repeat(101), 100), null);
});

test('a review is persisted and the prediction is left alone', async () => {
  await withStore(async () => {
    const stored = await insertCandidate(insert());
    assert.ok(stored);
    const reviewed = applyReview(stored, { status: 'rejected', correctedLabel: 'phone', reviewedAt: REVIEWED_AT });
    const saved = await saveCandidateReview(reviewed);
    assert.ok(saved);
    assert.equal(saved.review.status, 'rejected');
    assert.equal(saved.review.correctedLabel, 'phone');
    assert.equal(saved.review.reviewedAt, REVIEWED_AT);
    assert.equal(saved.prediction.label, 'knife', 'the rejected prediction is still recorded as a prediction');
  });
});

test('a corrected label is never reported on a row that is not rejected', async () => {
  await withStore(async () => {
    const stored = await insertCandidate(insert());
    assert.ok(stored);
    // Reject with a correction, then accept. The stale column must not surface
    // as a label on an accepted sample.
    await saveCandidateReview(applyReview(stored, { status: 'rejected', correctedLabel: 'phone', reviewedAt: REVIEWED_AT }));
    const accepted = await saveCandidateReview({
      ...stored,
      review: { status: 'accepted', reviewedAt: REVIEWED_AT },
    });
    assert.ok(accepted);
    assert.equal(accepted.review.status, 'accepted');
    assert.equal(accepted.review.correctedLabel, undefined);
  });
});

test('reviewing a row that is not there reports nothing rather than inventing one', async () => {
  await withStore(async () => {
    const missing = await saveCandidateReview({
      ...insert(), id: 'nope', review: { status: 'accepted', reviewedAt: REVIEWED_AT },
    } as CandidateSample);
    assert.equal(missing, null);
    assert.equal(await getCandidate('nope'), null);
  });
});

test('the queue can be filtered by status and counted', async () => {
  await withStore(async () => {
    await insertCandidate(insert({ id: 'a', dedupKey: 'key-a' }));
    await insertCandidate(insert({ id: 'b', dedupKey: 'key-b' }));
    const first = await getCandidate('a');
    assert.ok(first);
    await saveCandidateReview(applyReview(first, { status: 'accepted', reviewedAt: REVIEWED_AT }));

    assert.deepEqual((await listCandidates({ status: 'pending' })).map((row) => row.id), ['b']);
    assert.deepEqual((await listCandidates({ status: 'accepted' })).map((row) => row.id), ['a']);
    assert.deepEqual(await countCandidatesByStatus(), { pending: 1, accepted: 1, rejected: 0, ignored: 0 });
  });
});

test('the queue can be ordered by priority so a backlog is worked usefully', async () => {
  await withStore(async () => {
    await insertCandidate(insert({ id: 'low', priority: 1, dedupKey: 'key-low' }));
    await insertCandidate(insert({ id: 'high', priority: 9, dedupKey: 'key-high' }));
    assert.deepEqual((await listCandidates({ orderBy: 'priority' })).map((row) => row.id), ['high', 'low']);
  });
});

test('an unavailable local store degrades to empty instead of throwing', async () => {
  // A side channel may not be a single point of failure for camera monitoring.
  await withStore(async () => {
    assert.deepEqual(await listCandidates(), []);
    assert.equal(await getCandidate('anything'), null);
    assert.deepEqual(await countCandidatesByStatus(), { pending: 0, accepted: 0, rejected: 0, ignored: 0 });
  }, { VISIONAI_AI_REVIEW_DB: '/dev/null/not-a-directory/ai-review.db' });
});
