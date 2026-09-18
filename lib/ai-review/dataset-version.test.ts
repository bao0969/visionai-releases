import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDatasetVersion,
  formatDatasetVersion,
  hashRecords,
  nextDatasetVersion,
  parseDatasetVersion,
  serializeDatasetVersion,
  serializeRecords,
  verifyDatasetVersion,
  DatasetLeakageError,
} from './dataset-version.ts';
import type { DatasetRecord, Split } from './dataset-builder.ts';

function record(id: string, overrides: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    sampleId: id,
    sessionKey: `incident-${id}`,
    split: 'train' as Split,
    groundTruth: ['Dao'],
    polarity: 'positive',
    groundTruthSource: 'confirmed_prediction',
    origin: 'reviewed_candidate',
    cameraId: 'CAM-01',
    capturedAt: '2026-09-18T08:00:00.000Z',
    model: 'knife',
    modelVersion: 'knife@sha256:abcd',
    predictedLabel: 'Dao',
    confidence: 0.54,
    threshold: 0.45,
    hardExampleReasons: ['near_threshold'],
    conditions: { occluded: false },
    evidence: { thumbnailPresent: true, clipId: null },
    ...overrides,
  };
}

const INPUT = {
  datasetVersion: 'dataset-v0001',
  createdAt: '2026-09-18T12:00:00.000Z',
  sourceBranch: 'feature/active-learning-auto-dataset',
  sourceCommit: 'cddd3dc',
  selectionPolicyVersion: 'v1',
  mixStrategy: { mode: 'natural' as const },
  duplicatesSuppressed: 3,
};

/* -- version naming ------------------------------------------------------- */

test('versions are zero-padded so lexical order is chronological order', () => {
  assert.equal(formatDatasetVersion(1), 'dataset-v0001');
  assert.equal(formatDatasetVersion(42), 'dataset-v0042');
  assert.ok('dataset-v0002' > 'dataset-v0001');
  assert.ok('dataset-v0010' > 'dataset-v0009', 'padding is what makes this true');
});

test('a version number must be a positive integer', () => {
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => formatDatasetVersion(bad), TypeError, `${bad} was accepted`);
  }
});

test('the next version is one past the highest that exists', () => {
  assert.equal(nextDatasetVersion([]), 'dataset-v0001');
  assert.equal(nextDatasetVersion(['dataset-v0001', 'dataset-v0003']), 'dataset-v0004');
  // Junk in the directory does not shift the sequence.
  assert.equal(nextDatasetVersion(['dataset-v0002', 'notes.txt', 'dataset-old']), 'dataset-v0003');
  assert.equal(parseDatasetVersion('dataset-v0007'), 7);
  assert.equal(parseDatasetVersion('dataset-7'), null);
});

/* -- immutability and integrity ------------------------------------------ */

test('the content hash covers the records and ignores their order', () => {
  const a = [record('a'), record('b')];
  const b = [record('b'), record('a')];
  assert.equal(hashRecords(a), hashRecords(b), 'the same rows are the same dataset');
});

test('changing any field changes the hash', () => {
  const base = [record('a')];
  assert.notEqual(hashRecords(base), hashRecords([record('a', { split: 'test' })]));
  assert.notEqual(hashRecords(base), hashRecords([record('a', { groundTruth: ['Điện thoại'] })]));
  assert.notEqual(hashRecords(base), hashRecords([record('a', { confidence: 0.55 })]));
  assert.notEqual(hashRecords(base), hashRecords([record('a'), record('b')]));
});

test('a version verifies against its own records', () => {
  const version = createDatasetVersion([record('a'), record('b')], INPUT);
  assert.deepEqual(verifyDatasetVersion(version), { ok: true });
});

test('a version whose records were altered no longer verifies', () => {
  // This is what immutability buys: "candidate B beat candidate A on v0007" is
  // only a comparison if v0007 cannot have changed between the two runs.
  const version = createDatasetVersion([record('a')], INPUT);
  const tampered = { manifest: version.manifest, records: [record('a', { groundTruth: ['Điện thoại'] })] };
  const result = verifyDatasetVersion(tampered);
  assert.equal(result.ok, false);
  assert.match(result.ok === false ? result.reason : '', /contentHash/);
});

test('a version with the wrong sample count no longer verifies', () => {
  const version = createDatasetVersion([record('a'), record('b')], INPUT);
  const tampered = { manifest: { ...version.manifest, sampleCount: 99 }, records: version.records };
  assert.equal(verifyDatasetVersion(tampered).ok, false);
});

/* -- leakage is fatal, not a warning -------------------------------------- */

test('building a version with split leakage throws rather than recording it', () => {
  // A test set that shares an incident with the training set produces metrics
  // that look good and mean nothing, and the promotion gate downstream depends
  // on being able to trust them.
  assert.throws(
    () => createDatasetVersion([
      record('a', { sessionKey: 'incident-1', split: 'train' }),
      record('b', { sessionKey: 'incident-1', split: 'test' }),
    ], INPUT),
    DatasetLeakageError,
  );
});

test('a version that leaks is reported as unverifiable', () => {
  const version = createDatasetVersion([record('a')], INPUT);
  const leaked = {
    manifest: version.manifest,
    records: [record('a', { sessionKey: 'x', split: 'train' }), record('b', { sessionKey: 'x', split: 'test' })],
  };
  const result = verifyDatasetVersion(leaked);
  assert.equal(result.ok, false);
});

/* -- the manifest is the provenance chain --------------------------------- */

test('the manifest records everything needed to walk a row back to its origin', () => {
  const version = createDatasetVersion([
    record('a', { split: 'train' }),
    record('b', { split: 'val', cameraId: 'CAM-02' }),
    record('c', { split: 'test', model: 'phone', groundTruth: ['Điện thoại'] }),
  ], INPUT);
  const { manifest } = version;
  assert.equal(manifest.datasetVersion, 'dataset-v0001');
  assert.equal(manifest.sourceBranch, 'feature/active-learning-auto-dataset');
  assert.equal(manifest.sourceCommit, 'cddd3dc');
  assert.equal(manifest.selectionPolicyVersion, 'v1');
  assert.equal(manifest.sampleCount, 3);
  assert.deepEqual([manifest.trainCount, manifest.valCount, manifest.testCount], [1, 1, 1]);
  assert.deepEqual([...manifest.classes], ['Dao', 'Điện thoại']);
  assert.deepEqual([...manifest.cameraIds], ['CAM-01', 'CAM-02']);
  assert.deepEqual([...manifest.models], ['knife', 'phone']);
  assert.deepEqual([...manifest.reviewedSampleIds], ['a', 'b', 'c']);
  assert.equal(manifest.duplicatesSuppressed, 3);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.contentHash.length, 64);
});

test('a hard negative contributes its class to the manifest', () => {
  const version = createDatasetVersion([
    record('a', { polarity: 'negative', groundTruth: [], negativeFor: 'Dao', groundTruthSource: 'confirmed_false_positive' }),
  ], INPUT);
  assert.deepEqual([...version.manifest.classes], ['Dao']);
  assert.deepEqual(version.manifest.distribution.negatives, { Dao: 1 });
});

test('base rows are not counted as reviewed samples', () => {
  const version = createDatasetVersion([
    record('a'),
    record('b', { origin: 'base' }),
  ], INPUT);
  assert.deepEqual([...version.manifest.reviewedSampleIds], ['a'], 'only reviewed rows carry a review to walk back to');
  assert.equal(version.manifest.distribution.byOrigin.base, 1);
});

/* -- claims the manifest refuses to make on its own ------------------------ */

test('a version does not claim to contain real CCTV unless told', () => {
  // Every accuracy claim downstream is gated on this. False is the safe
  // direction for something nobody has verified.
  assert.equal(createDatasetVersion([record('a')], INPUT).manifest.containsRealCctv, false);
  assert.equal(
    createDatasetVersion([record('a')], { ...INPUT, containsRealCctv: true }).manifest.containsRealCctv,
    true,
  );
});

test('a version does not claim to be anonymised, and never claims audio', () => {
  const manifest = createDatasetVersion([record('a')], INPUT).manifest;
  assert.equal(manifest.privacy.anonymized, false);
  assert.equal(manifest.privacy.audioIncluded, false);
});

test('balancing is stated and defaults to natural', () => {
  assert.equal(createDatasetVersion([record('a')], INPUT).manifest.balancingStrategy, 'natural');
  assert.equal(
    createDatasetVersion([record('a')], { ...INPUT, balancingStrategy: 'oversampled' }).manifest.balancingStrategy,
    'oversampled',
  );
});

/* -- serialization -------------------------------------------------------- */

test('records serialize in the schema training/benchmark.py already reads', () => {
  const version = createDatasetVersion([record('a')], INPUT);
  const line = JSON.parse(serializeRecords(version.records).trim()) as Record<string, unknown>;
  // The five fields benchmark.py requires.
  for (const field of ['sample_id', 'session_key', 'split', 'ground_truth', 'predictions', 'conditions']) {
    assert.ok(field in line, `benchmark.py requires ${field}`);
  }
  assert.deepEqual(line.predictions, [], 'filled in at benchmark time, present so the schema is visible');
  assert.equal(line.session_key, 'incident-a');
  assert.deepEqual(line.ground_truth, ['Dao']);
  // ...and the provenance the benchmark does not need but an audit does.
  assert.equal(line.camera_id, 'CAM-01');
  assert.equal(line.model_version, 'knife@sha256:abcd');
  assert.equal(line.ground_truth_source, 'confirmed_prediction');
});

test('serialization is deterministic', () => {
  const version = createDatasetVersion([record('b'), record('a')], INPUT);
  const first = serializeDatasetVersion(version);
  const second = serializeDatasetVersion(createDatasetVersion([record('a'), record('b')], INPUT));
  assert.equal(first.recordsJsonl, second.recordsJsonl);
  assert.equal(first.manifestJson, second.manifestJson);
});

test('an empty dataset serializes to an empty file, not a stray newline', () => {
  assert.equal(serializeRecords([]), '');
});
