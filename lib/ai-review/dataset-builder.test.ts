import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignSplit,
  buildDatasetRecords,
  describeDistribution,
  findSplitLeakage,
  incidentKeyOf,
  mixBaseRecords,
  DEFAULT_BUILDER_OPTIONS,
  DatasetConflictError,
  type DatasetRecord,
} from './dataset-builder.ts';
import type { CandidateSample } from './candidate.ts';

const REVIEWED_AT = '2026-09-18T08:05:00.000Z';

test('nearby frames across a time bucket and across labels share one protected session', () => {
  const first = accepted({ id: 'before', source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: '2026-09-18T08:00:29.900Z' } });
  const second = accepted({ id: 'after', source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: '2026-09-18T08:00:30.100Z' },
    prediction: { ...first.prediction, label: 'Điện thoại' } });
  const built = buildDatasetRecords([first, second], {}, [{ sampleId: first.id, split: 'test',
    cameraId: first.source.cameraId, capturedAt: first.source.capturedAt }]);
  assert.equal(new Set(built.records.map((row) => row.sessionKey)).size, 1);
  assert.ok(built.records.every((row) => row.split === 'test'));
  assert.throws(() => buildDatasetRecords([first, second], {}, [
    { sampleId: first.id, split: 'train', cameraId: first.source.cameraId, capturedAt: first.source.capturedAt },
    { sampleId: second.id, split: 'test', cameraId: second.source.cameraId, capturedAt: second.source.capturedAt },
  ]), DatasetConflictError);
});

test('a new review replaces a contradictory base row rather than teaching both labels', () => {
  const [current] = buildDatasetRecords([falsePositive({ id: 'same' })]).records;
  const old = { ...current, polarity: 'positive' as const, groundTruth: ['Dao'] };
  const mixed = mixBaseRecords([current], [old], { mode: 'natural' });
  assert.deepEqual(mixed.records, [current]);
  assert.equal(mixed.usedBase, 0);
  assert.throws(() => mixBaseRecords([], [old, current], { mode: 'natural' }), DatasetConflictError);
});

test('duplicate suppression cannot remove the bridge of a continuous incident', () => {
  const candidates = [0, 29, 31, 59].map((seconds, index) => accepted({ id: `bridge-${index}`,
    priority: index === 0 || index === 3 ? 100 : 1,
    source: { cameraId: 'CAM-01', sourceType: 'rtsp',
      capturedAt: new Date(Date.parse('2026-09-18T08:00:00.000Z') + seconds * 1000).toISOString() },
  }));
  const built = buildDatasetRecords(candidates, { maxRecordsPerIncident: 1 });
  assert.equal(built.records.length, 2);
  assert.equal(new Set(built.records.map((row) => row.sessionKey)).size, 1);
});

function candidate(overrides: Partial<CandidateSample> = {}): CandidateSample {
  return {
    id: 'candidate-1',
    createdAt: '2026-09-18T08:00:00.000Z',
    source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
    prediction: { model: 'knife', modelVersion: 'knife@sha256:abcd', label: 'Dao', confidence: 0.54, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    evidence: {},
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4 },
    review: { status: 'pending' },
    privacy: { audioIncluded: false, anonymized: false },
    ...overrides,
  };
}

const accepted = (over: Partial<CandidateSample> = {}) =>
  candidate({ review: { status: 'accepted', reviewedAt: REVIEWED_AT }, ...over });
const corrected = (label: string, over: Partial<CandidateSample> = {}) =>
  candidate({ review: { status: 'rejected', reviewedAt: REVIEWED_AT, correctedLabel: label }, ...over });
const falsePositive = (over: Partial<CandidateSample> = {}) =>
  candidate({ review: { status: 'rejected', reviewedAt: REVIEWED_AT, reasons: ['false_positive'] }, ...over });

/* -- what may and may not enter a dataset -------------------------------- */

test('a pending sample never enters the dataset', () => {
  const result = buildDatasetRecords([candidate()]);
  assert.deepEqual(result.records, []);
  assert.equal(result.unusable.length, 1);
  assert.match(result.unusable[0].reason, /nobody has reviewed/);
});

test('an ignored sample never enters the dataset', () => {
  // Looked at and declined is not a label, and it is not "unlabelled data" to be
  // picked up by a semi-supervised trick later either.
  const result = buildDatasetRecords([
    candidate({ review: { status: 'ignored', reviewedAt: REVIEWED_AT } }),
  ]);
  assert.deepEqual(result.records, []);
  assert.equal(result.unusable.length, 1);
  assert.match(result.unusable[0].reason, /declined to rule/);
});

test('an accepted sample becomes a positive carrying the confirmed label', () => {
  const [record] = buildDatasetRecords([accepted()]).records;
  assert.equal(record.polarity, 'positive');
  assert.deepEqual([...record.groundTruth], ['Dao']);
  assert.equal(record.groundTruthSource, 'confirmed_prediction');
  // The prediction is still reported separately from the truth.
  assert.equal(record.predictedLabel, 'Dao');
  assert.equal(record.confidence, 0.54);
});

test('a corrected rejection becomes a positive for the corrected label only', () => {
  const [record] = buildDatasetRecords([corrected('Điện thoại')]).records;
  assert.deepEqual([...record.groundTruth], ['Điện thoại']);
  assert.equal(record.groundTruthSource, 'corrected_label');
  assert.equal(record.predictedLabel, 'Dao', 'the rejected prediction is recorded, not used as a label');
});

test('a confirmed false positive becomes a hard negative, not a positive for anything', () => {
  const [record] = buildDatasetRecords([falsePositive()]).records;
  assert.equal(record.polarity, 'negative');
  assert.deepEqual([...record.groundTruth], [], 'a negative asserts an absence and carries no label');
  assert.equal(record.negativeFor, 'Dao');
  assert.equal(record.groundTruthSource, 'confirmed_false_positive');
});

test('a bare rejection produces no row at all', () => {
  // "Wrong" without "wrong how" does not say what is in the frame. Guessing a
  // class here is how a dataset acquires labels nobody ever gave.
  const result = buildDatasetRecords([
    candidate({ review: { status: 'rejected', reviewedAt: REVIEWED_AT } }),
  ]);
  assert.deepEqual(result.records, []);
  assert.equal(result.unusable.length, 1);
  assert.match(result.unusable[0].reason, /without ground truth/);
});

test('a hard negative is not displaced by a positive for a different class', () => {
  // One tracked person, one moment: the knife model was wrong and the phone
  // model was right. Those are two different facts and the dataset needs both.
  // Capping per incident alone dropped the hard negative, which is the more
  // valuable of the two and the harder one to collect.
  const result = buildDatasetRecords([
    falsePositive({ id: 'knife-was-wrong' }),
    accepted({ id: 'phone-was-right', prediction: { model: 'phone', modelVersion: 'v', label: 'Điện thoại', confidence: 0.8, threshold: 0.22 } }),
  ], { maxRecordsPerIncident: 1 });
  assert.equal(result.records.length, 2);
  const negative = result.records.find((r) => r.polarity === 'negative');
  const positive = result.records.find((r) => r.polarity === 'positive');
  assert.equal(negative?.negativeFor, 'Dao');
  assert.deepEqual([...(positive?.groundTruth ?? [])], ['Điện thoại']);
  // ...and they still share one incident, so they cannot land in different
  // splits.
  assert.equal(negative?.sessionKey, positive?.sessionKey);
  assert.deepEqual(findSplitLeakage(result.records), []);
});

test('a mixed queue keeps only what resolves, and accounts for the rest', () => {
  const at = (iso: string) => ({ cameraId: 'CAM-01', sourceType: 'rtsp' as const, capturedAt: iso });
  const result = buildDatasetRecords([
    accepted({ id: 'a', source: at('2026-09-18T08:00:00.000Z') }),
    corrected('Điện thoại', { id: 'b', source: at('2026-09-18T09:00:00.000Z') }),
    falsePositive({ id: 'c', source: at('2026-09-18T10:00:00.000Z') }),
    candidate({ id: 'd' }),
    candidate({ id: 'e', review: { status: 'ignored', reviewedAt: REVIEWED_AT } }),
    candidate({ id: 'f', review: { status: 'rejected', reviewedAt: REVIEWED_AT } }),
  ]);
  assert.deepEqual(result.records.map((r) => r.sampleId).sort(), ['a', 'b', 'c']);
  assert.deepEqual(result.unusable.map((r) => r.candidateId).sort(), ['d', 'e', 'f']);
});

/* -- duplicate suppression ------------------------------------------------ */

test('near-identical frames from one incident are collapsed', () => {
  // Ten frames of one moment are not ten independent examples; counting them as
  // such teaches the model that this moment matters ten times as much.
  const burst = Array.from({ length: 10 }, (_, index) => accepted({
    id: `candidate-${index}`,
    priority: index,
    source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: new Date(Date.parse('2026-09-18T08:00:00.000Z') + index * 200).toISOString() },
  }));
  const result = buildDatasetRecords(burst);
  assert.equal(result.records.length, DEFAULT_BUILDER_OPTIONS.maxRecordsPerIncident);
  assert.equal(result.duplicatesSuppressed, 10 - DEFAULT_BUILDER_OPTIONS.maxRecordsPerIncident);
  // The survivors are the highest-priority ones, deterministically.
  assert.deepEqual(result.records.map((r) => r.sampleId).sort(), ['candidate-8', 'candidate-9']);
});

test('separate incidents are not collapsed into one', () => {
  const far = accepted({
    id: 'later',
    source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: '2026-09-18T09:00:00.000Z' },
  });
  const result = buildDatasetRecords([accepted({ id: 'earlier' }), far]);
  assert.equal(result.records.length, 2);
  assert.equal(result.duplicatesSuppressed, 0);
});

test('different cameras and tracks are different incidents', () => {
  const base = { cameraId: 'CAM-01', label: 'Dao', trackId: 4, capturedAtMs: 1_000_000 };
  const key = incidentKeyOf(base, 30_000);
  assert.notEqual(key, incidentKeyOf({ ...base, cameraId: 'CAM-02' }, 30_000));
  assert.notEqual(key, incidentKeyOf({ ...base, trackId: 5 }, 30_000));
  assert.notEqual(key, incidentKeyOf({ ...base, capturedAtMs: 5_000_000 }, 30_000));
  // Without a track the label is the subject: over-merging, on purpose.
  const untracked = incidentKeyOf({ ...base, trackId: null }, 30_000);
  assert.ok(untracked.includes('label:dao'));
});

/* -- splits and leakage --------------------------------------------------- */

test('an incident never spans two splits', () => {
  const burst = Array.from({ length: 40 }, (_, index) => accepted({
    id: `candidate-${index}`,
    environment: { frameWidth: 1280, frameHeight: 720, trackId: index % 7 },
    source: {
      cameraId: `CAM-0${index % 3}`,
      sourceType: 'rtsp',
      capturedAt: new Date(Date.parse('2026-09-18T08:00:00.000Z') + index * 7_000).toISOString(),
    },
  }));
  const result = buildDatasetRecords(burst, { maxRecordsPerIncident: 10 });
  assert.deepEqual(findSplitLeakage(result.records), []);
});

test('split assignment is stable as the dataset grows', () => {
  // An incident that was in `test` for v0003 must still be in `test` for v0004,
  // or no two dataset versions can be compared. A reshuffle over a longer list
  // would silently invalidate every historical metric.
  const ratios = DEFAULT_BUILDER_OPTIONS.splitRatios;
  const keys = Array.from({ length: 200 }, (_, index) => `CAM-01|track:${index}|99`);
  const first = keys.map((key) => assignSplit(key, ratios));
  const second = [...keys, 'CAM-09|track:999|1'].map((key) => assignSplit(key, ratios));
  assert.deepEqual(first, second.slice(0, keys.length));
});

test('split assignment is deterministic across runs and spreads across all three', () => {
  const ratios = DEFAULT_BUILDER_OPTIONS.splitRatios;
  const keys = Array.from({ length: 500 }, (_, index) => `CAM-0${index % 4}|track:${index}|${index}`);
  assert.deepEqual(keys.map((k) => assignSplit(k, ratios)), keys.map((k) => assignSplit(k, ratios)));
  const seen = new Set(keys.map((k) => assignSplit(k, ratios)));
  assert.deepEqual([...seen].sort(), ['test', 'train', 'val']);
});

test('leakage is detected when it exists', () => {
  const rows = [
    { sessionKey: 'incident-1', split: 'train', sampleId: 'a' },
    { sessionKey: 'incident-1', split: 'test', sampleId: 'b' },
    { sessionKey: 'incident-2', split: 'val', sampleId: 'c' },
  ] as unknown as DatasetRecord[];
  const leaks = findSplitLeakage(rows);
  assert.equal(leaks.length, 1);
  assert.equal(leaks[0].sessionKey, 'incident-1');
  assert.deepEqual(leaks[0].splits, ['test', 'train']);
});

/* -- anti-forgetting ------------------------------------------------------ */

function baseRecord(id: string): DatasetRecord {
  return {
    sampleId: id,
    sessionKey: `base-${id}`,
    split: 'train',
    groundTruth: ['Dao'],
    polarity: 'positive',
    groundTruthSource: 'confirmed_prediction',
    origin: 'reviewed_candidate',
    cameraId: 'openimages',
    capturedAt: '2026-01-01T00:00:00.000Z',
    model: 'knife',
    modelVersion: 'base',
    predictedLabel: 'Dao',
    confidence: 1,
    threshold: 0.45,
    hardExampleReasons: [],
    conditions: {},
    evidence: { thumbnailPresent: false, clipId: null },
  };
}

test('base records are carried forward and tagged as base', () => {
  // Retraining on a few hundred camera frames alone is how a model gets better
  // on one camera and forgets everything the original corpus taught it.
  const reviewed = buildDatasetRecords([accepted()]).records;
  const base = Array.from({ length: 5 }, (_, index) => baseRecord(`base-${index}`));
  const { records, usedBase } = mixBaseRecords(reviewed, base, { mode: 'natural' });
  assert.equal(usedBase, 5);
  assert.equal(records.length, 6);
  const distribution = describeDistribution(records);
  assert.equal(distribution.byOrigin.base, 5);
  assert.equal(distribution.byOrigin.reviewed_candidate, 1);
});

test('the base mix is capped by a stated ratio, never by a hidden default', () => {
  const reviewed = buildDatasetRecords([accepted({ id: 'a' }), accepted({
    id: 'b',
    source: { cameraId: 'CAM-01', sourceType: 'rtsp', capturedAt: '2026-09-18T10:00:00.000Z' },
  })]).records;
  const base = Array.from({ length: 20 }, (_, index) => baseRecord(`base-${String(index).padStart(2, '0')}`));
  const { usedBase } = mixBaseRecords(reviewed, base, { mode: 'capped', baseToReviewedRatio: 3 });
  assert.equal(usedBase, reviewed.length * 3);
});

test('mixing keeps the split guarantee across the combined set', () => {
  const reviewed = buildDatasetRecords([accepted()]).records;
  const base = Array.from({ length: 30 }, (_, index) => baseRecord(`base-${index}`));
  const { records } = mixBaseRecords(reviewed, base, { mode: 'natural' });
  assert.deepEqual(findSplitLeakage(records), []);
});

/* -- reporting ------------------------------------------------------------ */

test('class distribution is reported, including negatives and per camera', () => {
  const result = buildDatasetRecords([
    accepted({ id: 'a' }),
    corrected('Điện thoại', { id: 'b', source: { cameraId: 'CAM-02', sourceType: 'rtsp', capturedAt: '2026-09-18T09:00:00.000Z' } }),
    falsePositive({ id: 'c', source: { cameraId: 'CAM-02', sourceType: 'rtsp', capturedAt: '2026-09-18T10:00:00.000Z' } }),
  ]);
  assert.deepEqual(result.distribution.positives, { Dao: 1, 'Điện thoại': 1 });
  assert.deepEqual(result.distribution.negatives, { Dao: 1 });
  assert.deepEqual(result.distribution.byCamera, { 'CAM-01': 1, 'CAM-02': 2 });
});

test('only measured conditions are recorded', () => {
  const [plain] = buildDatasetRecords([accepted()]).records;
  // Lighting and distance are not measured for a candidate, so they are absent
  // rather than defaulted to something that reads like a measurement.
  assert.deepEqual(plain.conditions, { occluded: false });

  const [dark] = buildDatasetRecords([accepted({
    hardExampleReasons: ['occluded_object'],
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4, cameraQuality: 'too-dark' },
  })]).records;
  assert.deepEqual(dark.conditions, { occluded: true, lighting: 'night' });
});

test('provenance survives into every row', () => {
  const [record] = buildDatasetRecords([accepted()]).records;
  assert.equal(record.sampleId, 'candidate-1');
  assert.equal(record.cameraId, 'CAM-01');
  assert.equal(record.model, 'knife');
  assert.equal(record.modelVersion, 'knife@sha256:abcd');
  assert.equal(record.capturedAt, '2026-09-18T07:59:59.000Z');
  assert.deepEqual([...record.hardExampleReasons], ['near_threshold']);
});
