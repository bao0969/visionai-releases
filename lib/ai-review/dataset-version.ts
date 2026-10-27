/**
 * A dataset version, and the reasons it is immutable.
 *
 * A model's metrics are only meaningful next to the data that produced them. If
 * `dataset-v0007` can be rebuilt in place with different rows, then "candidate B
 * scored better than candidate A on v0007" is not a comparison — it is two
 * numbers about two different things wearing the same name. So a version is
 * written once, carries a checksum over its own contents, and `writeDatasetVersion`
 * refuses to overwrite one that exists.
 *
 * The manifest is the provenance chain. Every row can be walked back:
 *
 *   training run → dataset version → reviewed sample id → candidate → camera,
 *   time, model, model version, and the operator decision that labelled it
 *
 * Nothing in that chain is reconstructed later from a guess; each link is
 * recorded when it is created, which is the only time it is known for certain.
 */

import { createHash } from 'node:crypto';
import {
  countSplits,
  describeDistribution,
  findSplitLeakage,
  type ClassDistribution,
  type DatasetRecord,
  type MixStrategy,
  type Split,
} from './dataset-builder.ts';

export const DATASET_SCHEMA_VERSION = 1;

export type DatasetManifest = Readonly<{
  schemaVersion: number;
  datasetVersion: string;
  createdAt: string;
  /** Where the code that built this came from. A dataset built on an
   * experimental branch must be identifiable as such for ever. */
  sourceBranch: string;
  sourceCommit: string;
  /** Which selection policy chose the rows. Two versions built under different
   * policies are not comparable, so the policy travels with the data. */
  selectionPolicyVersion: string;
  sampleCount: number;
  reviewedExport?: Readonly<{ loaded: number; available: number; complete: boolean }>;
  trainCount: number;
  valCount: number;
  testCount: number;
  classes: readonly string[];
  cameraIds: readonly string[];
  models: readonly string[];
  /** Every reviewed sample that contributed, so a row can be walked back to the
   * operator decision that labelled it. */
  reviewedSampleIds: readonly string[];
  /** Versions this one builds on, for a lineage that survives rebuilds. */
  sourceDatasetVersions: readonly string[];
  baseDataset: string | null;
  mixStrategy: MixStrategy;
  distribution: ClassDistribution;
  /** Stated, never silently applied. `natural` means nothing was resampled. */
  balancingStrategy: 'natural' | 'weighted' | 'undersampled' | 'oversampled';
  duplicatesSuppressed: number;
  /** SHA-256 over the canonical serialization of every record. Two versions with
   * the same checksum contain the same rows, whatever they are called. */
  contentHash: string;
  /** Recorded rather than assumed: if this is false, no claim about CCTV
   * accuracy may be made from anything trained on this version. */
  containsRealCctv: boolean;
  privacy: Readonly<{ audioIncluded: false; anonymized: boolean }>;
}>;

export type DatasetVersion = Readonly<{
  manifest: DatasetManifest;
  records: readonly DatasetRecord[];
}>;

/** Deterministic serialization: key order must not depend on insertion order, or
 * the same rows would hash differently on different runs. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashRecords(records: readonly DatasetRecord[]): string {
  const ordered = [...records].sort((a, b) => a.sampleId.localeCompare(b.sampleId));
  return createHash('sha256').update(ordered.map(canonical).join('\n')).digest('hex');
}

/** `dataset-v0001`, `dataset-v0002`, … Zero-padded so lexical order is
 * chronological order, which matters the moment anyone lists a directory. */
export function formatDatasetVersion(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new TypeError('Số thứ tự phiên bản dữ liệu phải là số nguyên dương.');
  }
  return `dataset-v${String(sequence).padStart(4, '0')}`;
}

export function parseDatasetVersion(version: string): number | null {
  const match = /^dataset-v(\d{4,})$/.exec(version.trim());
  if (!match) return null;
  const sequence = Number(match[1]);
  return Number.isSafeInteger(sequence) && sequence >= 1 ? sequence : null;
}

/** The next unused version, from whatever already exists. Takes the list rather
 * than reading a directory so it can be tested and so the caller decides what
 * "exists" means (filesystem, object store, database). */
export function nextDatasetVersion(existing: readonly string[]): string {
  const highest = existing.reduce((max, name) => Math.max(max, parseDatasetVersion(name) ?? 0), 0);
  return formatDatasetVersion(highest + 1);
}

export type ManifestInput = Readonly<{
  datasetVersion: string;
  createdAt: string;
  sourceBranch: string;
  sourceCommit: string;
  selectionPolicyVersion: string;
  mixStrategy: MixStrategy;
  baseDataset?: string | null;
  sourceDatasetVersions?: readonly string[];
  duplicatesSuppressed: number;
  balancingStrategy?: DatasetManifest['balancingStrategy'];
  /** Must be supplied by the caller and must be true only if real camera
   * footage genuinely contributed. Defaults to false: the safe direction for a
   * claim nobody has verified. */
  containsRealCctv?: boolean;
  anonymized?: boolean;
}>;

export class DatasetLeakageError extends Error {
  // Declared and assigned explicitly rather than as a constructor parameter
  // property: the test runner strips types rather than compiling them, and
  // parameter properties are syntax it cannot strip.
  readonly leaks: ReturnType<typeof findSplitLeakage>;

  constructor(leaks: ReturnType<typeof findSplitLeakage>) {
    super(
      `[dataset] Rò rỉ giữa các tập: ${leaks.length} nhóm xuất hiện ở nhiều split. `
      + 'Một sự cố nằm cả ở train lẫn test khiến mọi chỉ số đo được trở nên vô nghĩa.',
    );
    this.name = 'DatasetLeakageError';
    this.leaks = leaks;
  }
}

/**
 * Build the manifest for a set of records.
 *
 * Fails on leakage rather than recording it as a warning. A dataset whose test
 * set shares an incident with its training set produces metrics that look good
 * and mean nothing, and the whole point of the promotion gate downstream is that
 * its inputs can be trusted.
 */
export function createDatasetVersion(
  records: readonly DatasetRecord[],
  input: ManifestInput,
): DatasetVersion {
  if (new Set(records.map((record) => record.sampleId)).size !== records.length) {
    throw new TypeError('[dataset] Duplicate sample ids must be resolved before publishing.');
  }
  const leaks = findSplitLeakage(records);
  if (leaks.length) throw new DatasetLeakageError(leaks);

  const counts = countSplits(records);
  const classes = new Set<string>();
  const cameraIds = new Set<string>();
  const models = new Set<string>();
  const reviewedSampleIds: string[] = [];
  for (const record of records) {
    for (const label of record.groundTruth) classes.add(label);
    if (record.negativeFor) classes.add(record.negativeFor);
    cameraIds.add(record.cameraId);
    models.add(record.model);
    if (record.origin === 'reviewed_candidate') reviewedSampleIds.push(record.sampleId);
  }

  const manifest: DatasetManifest = {
    schemaVersion: DATASET_SCHEMA_VERSION,
    datasetVersion: input.datasetVersion,
    createdAt: new Date(input.createdAt).toISOString(),
    sourceBranch: input.sourceBranch,
    sourceCommit: input.sourceCommit,
    selectionPolicyVersion: input.selectionPolicyVersion,
    sampleCount: records.length,
    trainCount: counts.train,
    valCount: counts.val,
    testCount: counts.test,
    classes: [...classes].sort(),
    cameraIds: [...cameraIds].sort(),
    models: [...models].sort(),
    reviewedSampleIds: reviewedSampleIds.sort(),
    sourceDatasetVersions: [...(input.sourceDatasetVersions ?? [])].sort(),
    baseDataset: input.baseDataset ?? null,
    mixStrategy: input.mixStrategy,
    distribution: describeDistribution(records),
    balancingStrategy: input.balancingStrategy ?? 'natural',
    duplicatesSuppressed: input.duplicatesSuppressed,
    contentHash: hashRecords(records),
    // False unless the caller can show otherwise. Every accuracy claim
    // downstream is gated on this being true.
    containsRealCctv: input.containsRealCctv === true,
    privacy: { audioIncluded: false, anonymized: input.anonymized === true },
  };
  return { manifest, records: [...records].sort((a, b) => a.sampleId.localeCompare(b.sampleId)) };
}

/** JSONL, one record per line, in the schema `training/benchmark.py` already
 * reads — so a built version can be scored by the existing benchmark without a
 * translation layer that could disagree with it. */
export function serializeRecords(records: readonly DatasetRecord[]): string {
  const lines = [...records]
    .sort((a, b) => a.sampleId.localeCompare(b.sampleId))
    .map((record) => JSON.stringify({
      sample_id: record.sampleId,
      session_key: record.sessionKey,
      split: record.split,
      ground_truth: [...record.groundTruth],
      // `predictions` is what a model produced and is filled in at benchmark
      // time by training/capture_predictions.py. It is empty here, and
      // deliberately present, so the schema a benchmark expects is visible in
      // the dataset rather than being a convention someone has to know.
      predictions: [],
      conditions: record.conditions,
      polarity: record.polarity,
      ...(record.negativeFor === undefined ? {} : { negative_for: record.negativeFor }),
      ground_truth_source: record.groundTruthSource,
      origin: record.origin,
      camera_id: record.cameraId,
      captured_at: record.capturedAt,
      model: record.model,
      model_version: record.modelVersion,
      predicted_label: record.predictedLabel,
      confidence: record.confidence,
      threshold: record.threshold,
      hard_example_reasons: [...record.hardExampleReasons],
      evidence: record.evidence,
    }));
  return lines.join('\n') + (lines.length ? '\n' : '');
}

/** Recompute the checksum and compare. Used before training and before
 * benchmarking: a version that has drifted is not the version the metrics will
 * claim it is. */
export function verifyDatasetVersion(version: DatasetVersion): { ok: true } | { ok: false; reason: string } {
  const recomputed = hashRecords(version.records);
  if (recomputed !== version.manifest.contentHash) {
    return { ok: false, reason: 'contentHash does not match the records it describes' };
  }
  if (version.records.length !== version.manifest.sampleCount) {
    return { ok: false, reason: 'sampleCount does not match the number of records' };
  }
  const leaks = findSplitLeakage(version.records);
  if (leaks.length) return { ok: false, reason: `split leakage in ${leaks.length} group(s)` };
  return { ok: true };
}

/** The filesystem shape a writer must produce. Kept as data so the pure logic
 * above stays testable without touching a disk. */
export type DatasetFiles = Readonly<{ manifestJson: string; recordsJsonl: string }>;

export function serializeDatasetVersion(version: DatasetVersion): DatasetFiles {
  return {
    manifestJson: JSON.stringify(version.manifest, null, 2) + '\n',
    recordsJsonl: serializeRecords(version.records),
  };
}

export type SplitCounts = Readonly<Record<Split, number>>;
