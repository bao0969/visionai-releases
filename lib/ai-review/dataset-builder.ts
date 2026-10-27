/**
 * Turn reviewed candidates into training records, or refuse to.
 *
 * This is the step where a mistake becomes permanent. Everything upstream is
 * recoverable — a bad candidate can be re-reviewed, a bad review can be
 * corrected — but once a row is written into a dataset version and a model is
 * trained on it, the error is in the weights. So the rule here is the same one
 * `resolveGroundTruth` enforces in ./export.ts, and it is enforced by *calling*
 * that function rather than by restating it: a review that does not resolve to a
 * label does not enter the dataset, in any form, under any relabelling.
 *
 * Four things this module will not do, each because doing it is how a dataset
 * quietly becomes fiction:
 *
 *  1. `pending` and `ignored` never enter. Not as positives, not as negatives,
 *     not as "unlabelled" rows for a semi-supervised trick later.
 *  2. A rejected prediction never becomes a positive for anything. "The model
 *     said knife and the operator said no" licenses a hard negative for knife
 *     and nothing else — in particular it does not license inventing whichever
 *     class the object "probably" was.
 *  3. Near-identical frames from one incident are collapsed. A camera produces
 *     ten near-copies of the same moment; counting them as ten independent
 *     examples inflates the dataset and teaches the model that this one moment
 *     matters ten times as much.
 *  4. Class distribution is reported, never silently corrected. A builder that
 *     quietly oversamples is a builder whose metrics cannot be compared across
 *     versions.
 *
 * And one it must do: keep a split a published version already gave a sample.
 * A sample that trained a model under v0003 and sits in `test` under v0004 has
 * turned v0004's test score into a memorisation score. Protected assignments
 * are honoured, and a contradiction between them is an error, not a choice.
 */

import {
  isReviewed,
  type CandidateSample,
} from './candidate.ts';
import { candidateToReviewSample, partitionReviewSamples, type GroundTruthSource } from './export.ts';

/** Splits, named as `training/benchmark.py` names them so a built dataset can be
 * scored by the existing benchmark without translation. */
export const SPLITS = ['train', 'val', 'test'] as const;
export type Split = typeof SPLITS[number];

/**
 * Where a record came from.
 *
 * `base` rows are the existing corpus — stock photography, replay captures,
 * whatever the previous dataset was built from. They are carried forward so a
 * model trained on new camera data does not forget everything it already knew;
 * see `mixBaseRecords`. The origin is stored on every row so a later analysis
 * can ask "how did the model do on the new camera data specifically", which is
 * impossible once the two are indistinguishable.
 */
export type RecordOrigin = 'reviewed_candidate' | 'base';

export type DatasetRecord = Readonly<{
  sampleId: string;
  /** The grouping key that must never span two splits. See `incidentKeyOf`. */
  sessionKey: string;
  split: Split;
  /** Classes present. Empty for a hard negative, which asserts an absence. */
  groundTruth: readonly string[];
  polarity: 'positive' | 'negative';
  /** Set on a hard negative: the class this frame must NOT produce. */
  negativeFor?: string;
  groundTruthSource: GroundTruthSource;
  origin: RecordOrigin;
  cameraId: string;
  capturedAt: string;
  model: string;
  modelVersion: string;
  /** What the model said. Kept beside the ground truth, never merged into it. */
  predictedLabel: string;
  confidence: number;
  threshold: number;
  hardExampleReasons: readonly string[];
  /** Condition slices for `training/benchmark.py`. Only conditions this
   * pipeline actually measures appear; nothing is inferred to fill the schema. */
  conditions: Readonly<Record<string, string | boolean>>;
  evidence: Readonly<{ thumbnailPresent: boolean; clipId: string | null }>;
}>;

/** A candidate that was reviewed but whose review resolves to no label. Reported
 * rather than dropped: "reviewed 400, dataset has 380" is a question, and the
 * answer is this list. */
export type UnusableRecord = Readonly<{
  candidateId: string;
  cameraId: string;
  reason: string;
}>;

export type ClassDistribution = Readonly<{
  positives: Readonly<Record<string, number>>;
  /** Keyed by the class the negative argues against. */
  negatives: Readonly<Record<string, number>>;
  byCamera: Readonly<Record<string, number>>;
  byOrigin: Readonly<Record<RecordOrigin, number>>;
}>;

export type BuilderOptions = Readonly<{
  /** Frames inside this window, on the same camera and track and label, are one
   * incident: one sample survives. Deterministic, and coarse on purpose. */
  incidentWindowMs: number;
  /** Most records one incident may contribute. More than one is useful — the
   * same object at two confidences teaches something — but ten near-copies do
   * not. */
  maxRecordsPerIncident: number;
  splitRatios: Readonly<{ train: number; val: number; test: number }>;
  /** Changing this changes which rows are selected, so it is recorded in the
   * manifest: two dataset versions built under different policies are not
   * comparable and must not be silently treated as if they were. */
  selectionPolicyVersion: string;
}>;

export const DEFAULT_BUILDER_OPTIONS: BuilderOptions = Object.freeze({
  incidentWindowMs: 30_000,
  maxRecordsPerIncident: 2,
  splitRatios: { train: 0.7, val: 0.15, test: 0.15 },
  // v2: the split unit is a chained camera session (see `sessionizeIncidents`),
  // not a fixed 30 s bucket, so v1 and v2 splits are not comparable.
  selectionPolicyVersion: 'v2',
});

/** A split a published dataset version (or the base corpus) already gave a
 * sample. The camera and time let it pull a new frame of the same moment into
 * its split even when the sample itself is no longer in the candidate store. */
export type ProtectedAssignment = Readonly<{
  sampleId: string;
  split: Split;
  cameraId: string;
  capturedAt: string;
}>;

/** Two facts about the same sample, or the same moment, that cannot both hold:
 * two splits, or two different rows under one id. Thrown, never resolved by
 * picking one, because either pick silently changes what an old metric meant. */
export class DatasetConflictError extends Error {
  // Assigned explicitly: the test runner strips types and cannot strip
  // parameter properties.
  readonly conflicts: readonly string[];

  constructor(message: string, conflicts: readonly string[]) {
    super(`${message} (${conflicts.length}): ${conflicts.slice(0, 10).join('; ')}`);
    this.name = 'DatasetConflictError';
    this.conflicts = conflicts;
  }
}

/** Deterministic serialization: key order must not depend on insertion order.
 * The content hash and the exact-duplicate check both use it, so "the same row"
 * means one thing. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function isSplit(value: unknown): value is Split {
  return typeof value === 'string' && (SPLITS as readonly string[]).includes(value);
}

/** One split per sample id across every source of protection, or an error. */
export function mergeProtectedAssignments(
  sources: readonly (readonly ProtectedAssignment[])[],
): ProtectedAssignment[] {
  const byId = new Map<string, ProtectedAssignment>();
  const conflicts: string[] = [];
  for (const source of sources) {
    for (const assignment of source) {
      if (!isSplit(assignment.split)) {
        conflicts.push(`${assignment.sampleId}: invalid split ${String(assignment.split)}`);
        continue;
      }
      const existing = byId.get(assignment.sampleId);
      if (!existing) byId.set(assignment.sampleId, assignment);
      else if (existing.split !== assignment.split) {
        conflicts.push(`${assignment.sampleId}: ${existing.split} vs ${assignment.split}`);
      }
    }
  }
  if (conflicts.length) {
    throw new DatasetConflictError('[dataset] Published versions disagree on a sample split', conflicts);
  }
  return [...byId.values()].sort((a, b) => a.sampleId.localeCompare(b.sampleId));
}

type SessionMember = Readonly<{ key: string; cameraId: string; capturedAtMs: number | null }>;

/**
 * The unit that must not span two splits: a chained camera session.
 *
 * Frames on one camera whose capture times are within `windowMs` of the
 * previous frame belong to one session, however long the chain runs. A fixed
 * time bucket put two frames 200 ms apart on either side of a boundary into
 * different groups, hashed them independently, and so leaked near-identical
 * frames between train and test about half the time.
 *
 * The session is per camera, not per track or label: candidates carry the
 * whole frame as evidence, so a knife sample and a posture sample of the same
 * moment are the same pixels whatever they are labelled. Over-merging costs
 * split granularity; under-merging costs the guarantee.
 *
 * Frames with no parseable time cannot be placed in a chain and share one
 * session per camera, which is the over-merging direction again.
 */
export function sessionizeIncidents(
  members: readonly SessionMember[],
  windowMs: number,
): Map<string, string> {
  const byCamera = new Map<string, SessionMember[]>();
  for (const member of members) {
    const camera = member.cameraId.trim().toLowerCase();
    const list = byCamera.get(camera) ?? [];
    list.push(member);
    byCamera.set(camera, list);
  }
  const window = Math.max(1, windowMs);
  const sessions = new Map<string, string>();
  for (const [camera, list] of byCamera) {
    const timed: Array<SessionMember & { capturedAtMs: number }> = [];
    for (const member of list) {
      if (member.capturedAtMs === null) sessions.set(member.key, `session|${camera}|time-unknown`);
      else timed.push(member as SessionMember & { capturedAtMs: number });
    }
    timed.sort((a, b) => a.capturedAtMs - b.capturedAtMs || a.key.localeCompare(b.key));
    let start = 0;
    let previous = Number.NEGATIVE_INFINITY;
    for (const member of timed) {
      if (member.capturedAtMs - previous > window) start = member.capturedAtMs;
      sessions.set(member.key, `session|${camera}|${start}`);
      previous = member.capturedAtMs;
    }
  }
  return sessions;
}

function timeOf(capturedAt: string): number | null {
  const ms = Date.parse(capturedAt);
  return Number.isFinite(ms) ? ms : null;
}

export type BuildResult = Readonly<{
  records: readonly DatasetRecord[];
  unusable: readonly UnusableRecord[];
  distribution: ClassDistribution;
  /** How many rows a duplicate-suppression pass removed, so the number is
   * visible rather than inferred from a total that looks smaller than expected. */
  duplicatesSuppressed: number;
  counts: Readonly<Record<Split, number>>;
}>;

/**
 * The duplicate-suppression group: one camera, one tracked subject, one label,
 * one coarse time window. Near-copies inside it are capped.
 *
 * This is not the split unit. Its fixed bucket has edges, which is harmless for
 * suppression (two frames either side of an edge are both kept) and fatal for
 * splitting; splits use `sessionizeIncidents`. A bucket's members are within one
 * window of each other, so they always fall in one session as well.
 *
 * Without a track id (only posture detections carry one, see
 * app/vision-base.ts) the subject falls back to the label, which over-merges.
 */
export function incidentKeyOf(
  sample: Readonly<{ cameraId: string; label: string; trackId?: number | null; capturedAtMs: number }>,
  windowMs: number,
): string {
  const subject = sample.trackId === undefined || sample.trackId === null
    ? `label:${sample.label.trim().toLowerCase()}`
    : `track:${sample.trackId}`;
  const bucket = Math.floor(sample.capturedAtMs / Math.max(1, windowMs));
  return `${sample.cameraId.trim().toLowerCase()}|${subject}|${bucket}`;
}

/** FNV-1a. A small, dependency-free, stable hash: the same key must land in the
 * same split on every machine and every run, or the test set is not a test set. */
function stableHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Assign a whole session to one split, by hashing its key.
 *
 * Hashed rather than shuffled so the assignment does not depend on what else is
 * in the list. A session's key can still change as the dataset grows (a new
 * frame can extend or bridge a chain), which is why published assignments are
 * pinned by `ProtectedAssignment` rather than trusted to re-hash the same way.
 */
export function assignSplit(
  sessionKey: string,
  ratios: BuilderOptions['splitRatios'],
): Split {
  const total = ratios.train + ratios.val + ratios.test;
  if (total <= 0) return 'train';
  const point = (stableHash(sessionKey) % 10_000) / 10_000 * total;
  if (point < ratios.train) return 'train';
  if (point < ratios.train + ratios.val) return 'val';
  return 'test';
}

/** Conditions this pipeline has actually measured. Nothing is guessed to fill
 * the schema: lighting and distance are not measured for a candidate, so they
 * are absent rather than defaulted, and `training/benchmark.py` simply does not
 * produce those slices. */
function conditionsOf(candidate: CandidateSample): Record<string, string | boolean> {
  const conditions: Record<string, string | boolean> = {
    occluded: candidate.hardExampleReasons.includes('occluded_object'),
  };
  // A frame we know was captured under bad light. Absent means not measured,
  // which is different from "the light was fine".
  if (candidate.environment.cameraQuality === 'too-dark') conditions.lighting = 'night';
  return conditions;
}

/**
 * Build dataset records from reviewed candidates.
 *
 * The ground-truth decision is delegated entirely to `partitionReviewSamples`,
 * which is what makes this safe: there is one implementation of "what may a
 * review assert", it already refuses to turn a rejection into its own label, and
 * anything it cannot resolve comes back as a queue item that becomes an
 * `unusable` row here instead of a training row.
 *
 * `protectedAssignments` are splits earlier published versions already gave.
 * A session containing a protected sample (or chained to a protected frame of
 * the same camera and moment) takes that split; a session that would join two
 * different protected splits throws `DatasetConflictError`.
 */
export function buildDatasetRecords(
  candidates: readonly CandidateSample[],
  options: Partial<BuilderOptions> = {},
  protectedAssignments: readonly ProtectedAssignment[] = [],
): BuildResult {
  const settings = { ...DEFAULT_BUILDER_OPTIONS, ...options };
  const unusable: UnusableRecord[] = [];
  const byId = new Map<string, CandidateSample>();
  const reviewSamples = [];

  for (const candidate of candidates) {
    // `isReviewed` is false for pending *and* for ignored. Both are excluded
    // here, before any labelling logic can see them.
    if (!isReviewed(candidate)) {
      unusable.push({
        candidateId: candidate.id,
        cameraId: candidate.source.cameraId,
        reason: candidate.review.status === 'pending'
          ? 'nobody has reviewed this sample'
          : 'a reviewer looked at this sample and declined to rule on it',
      });
      continue;
    }
    const sample = candidateToReviewSample(candidate);
    if (!sample) {
      unusable.push({ candidateId: candidate.id, cameraId: candidate.source.cameraId, reason: 'not a human ruling' });
      continue;
    }
    byId.set(candidate.id, candidate);
    reviewSamples.push(sample);
  }

  const { training, reviewQueue } = partitionReviewSamples(reviewSamples, {
    // The builder is not a reviewer; these fields exist to satisfy the record
    // shape and are not an authorship claim about the labels.
    reviewerId: 'dataset-builder',
    reviewedAt: new Date(0).toISOString(),
  });
  for (const item of reviewQueue) {
    unusable.push({ candidateId: item.eventId, cameraId: item.cameraId, reason: item.reason });
  }

  // Group by incident, then keep the most informative few per group. The
  // session key and split are filled in afterwards, from the survivors.
  type Draft = Omit<DatasetRecord, 'sessionKey' | 'split'>;
  const grouped = new Map<string, Array<{ record: Draft; priority: number }>>();
  let produced = 0;
  for (const row of training) {
    const candidate = byId.get(row.eventId);
    if (!candidate) continue;
    const capturedAtMs = timeOf(candidate.source.capturedAt);
    const incidentKey = incidentKeyOf({
      cameraId: candidate.source.cameraId,
      label: candidate.prediction.label,
      trackId: candidate.environment.trackId,
      capturedAtMs: capturedAtMs ?? 0,
    }, settings.incidentWindowMs);

    const record: Draft = {
      sampleId: candidate.id,
      groundTruth: row.trainingLabel ? [row.trainingLabel] : [],
      polarity: row.polarity,
      ...(row.negativeFor === undefined ? {} : { negativeFor: row.negativeFor }),
      groundTruthSource: row.groundTruthSource,
      origin: 'reviewed_candidate',
      cameraId: candidate.source.cameraId,
      capturedAt: candidate.source.capturedAt,
      model: candidate.prediction.model,
      modelVersion: candidate.prediction.modelVersion,
      predictedLabel: candidate.prediction.label,
      confidence: candidate.prediction.confidence,
      threshold: candidate.prediction.threshold,
      hardExampleReasons: [...candidate.hardExampleReasons],
      conditions: conditionsOf(candidate),
      evidence: {
        thumbnailPresent: Boolean(candidate.evidence.thumbnail),
        clipId: candidate.evidence.clipId ?? null,
      },
    };
    // Two different grouping keys, for two different jobs, and conflating them
    // loses data:
    //
    //  - the session (below) is what must never span two splits.
    //  - duplicate suppression keys on the incident *and* on what the row
    //    asserts.
    //
    // One tracked person can produce a hard negative for "Dao" and a positive
    // for "Điện thoại" in the same moment — the knife model was wrong and the
    // phone model was right. Those are different facts. Capping per incident
    // alone let the positive displace the hard negative, which is the more
    // valuable of the two and the harder one to collect.
    const assertionKey = record.polarity === 'negative'
      ? `neg:${record.negativeFor ?? record.predictedLabel}`
      : `pos:${[...record.groundTruth].sort().join(',')}`;
    const suppressionKey = `${incidentKey}|${assertionKey}`;
    const bucket = grouped.get(suppressionKey) ?? [];
    bucket.push({ record, priority: candidate.priority });
    grouped.set(suppressionKey, bucket);
    produced += 1;
  }

  const survivors: Draft[] = [];
  for (const bucket of grouped.values()) {
    // Highest selector priority first, then sample id, so the survivors of a
    // duplicate group are the same on every run and every machine.
    bucket.sort((a, b) => b.priority - a.priority || a.record.sampleId.localeCompare(b.record.sampleId));
    survivors.push(...bucket.slice(0, settings.maxRecordsPerIncident).map((entry) => entry.record));
  }

  // Keep suppressed frames in the temporal chain: removing a low-priority
  // bridge must not put the retained ends of one continuous incident in two splits.
  const allDrafts = [...grouped.values()].flatMap((bucket) => bucket.map((entry) => entry.record));
  const pinned = new Map(protectedAssignments.map((assignment) => [assignment.sampleId, assignment]));
  const current = new Set(allDrafts.map((record) => record.sampleId));
  const members: SessionMember[] = [
    ...allDrafts.map((record) => ({
      key: `current:${record.sampleId}`, cameraId: record.cameraId, capturedAtMs: timeOf(record.capturedAt),
    })),
    ...protectedAssignments
      .filter((assignment) => !current.has(assignment.sampleId))
      .map((assignment) => ({
        key: `protected:${assignment.sampleId}`, cameraId: assignment.cameraId, capturedAtMs: timeOf(assignment.capturedAt),
      })),
  ];
  const sessionOf = sessionizeIncidents(members, settings.incidentWindowMs);

  const pinsBySession = new Map<string, Map<Split, string[]>>();
  const sessionsWithCurrent = new Set<string>();
  for (const member of members) {
    const sessionKey = sessionOf.get(member.key) as string;
    const sampleId = member.key.slice(member.key.indexOf(':') + 1);
    if (member.key.startsWith('current:')) sessionsWithCurrent.add(sessionKey);
    const assignment = pinned.get(sampleId);
    if (!assignment) continue;
    const splits = pinsBySession.get(sessionKey) ?? new Map<Split, string[]>();
    splits.set(assignment.split, [...(splits.get(assignment.split) ?? []), sampleId]);
    pinsBySession.set(sessionKey, splits);
  }
  const conflicts: string[] = [];
  for (const sessionKey of sessionsWithCurrent) {
    const splits = pinsBySession.get(sessionKey);
    if (splits && splits.size > 1) {
      conflicts.push(`${sessionKey} → ${[...splits].map(([split, ids]) => `${split}(${ids.sort().join(',')})`).sort().join(' / ')}`);
    }
  }
  if (conflicts.length) {
    // Usually an incident an older build already split across train and test;
    // a new frame now chains the two halves. Either choice would rewrite what
    // an old metric measured, so the build stops instead.
    throw new DatasetConflictError('[dataset] A session joins samples that published versions put in different splits', conflicts.sort());
  }

  const records: DatasetRecord[] = survivors.map((record) => {
    const sessionKey = sessionOf.get(`current:${record.sampleId}`) as string;
    const pin = pinsBySession.get(sessionKey);
    return {
      ...record,
      sessionKey,
      split: pin ? [...pin.keys()][0] : assignSplit(sessionKey, settings.splitRatios),
    };
  });
  records.sort((a, b) => a.sampleId.localeCompare(b.sampleId));

  return {
    records,
    unusable,
    distribution: describeDistribution(records),
    duplicatesSuppressed: produced - records.length,
    counts: countSplits(records),
  };
}

export function countSplits(records: readonly DatasetRecord[]): Record<Split, number> {
  const counts: Record<Split, number> = { train: 0, val: 0, test: 0 };
  for (const record of records) counts[record.split] += 1;
  return counts;
}

/** Report the shape of the dataset. Reported, not corrected: a builder that
 * silently rebalances produces versions whose metrics cannot be compared. */
export function describeDistribution(records: readonly DatasetRecord[]): ClassDistribution {
  const positives: Record<string, number> = {};
  const negatives: Record<string, number> = {};
  const byCamera: Record<string, number> = {};
  const byOrigin: Record<RecordOrigin, number> = { reviewed_candidate: 0, base: 0 };
  for (const record of records) {
    if (record.polarity === 'negative') {
      const key = record.negativeFor ?? record.predictedLabel;
      negatives[key] = (negatives[key] ?? 0) + 1;
    } else {
      for (const label of record.groundTruth) positives[label] = (positives[label] ?? 0) + 1;
    }
    byCamera[record.cameraId] = (byCamera[record.cameraId] ?? 0) + 1;
    byOrigin[record.origin] += 1;
  }
  return { positives, negatives, byCamera, byOrigin };
}

/** How the base corpus and the new camera data were combined. Recorded on the
 * dataset version, because "trained on camera data" and "trained on camera data
 * plus the original corpus" are different experiments. */
export type MixStrategy = Readonly<{
  /** `natural` keeps every base record. `capped` limits the base corpus to a
   * multiple of the reviewed rows. No ratio is a default recommendation — there
   * is no evidence yet for what the right one is, so it is a parameter. */
  mode: 'natural' | 'capped';
  /** Only for `capped`: base records per reviewed record. */
  baseToReviewedRatio?: number;
}>;

/**
 * Carry the existing corpus forward alongside the new camera data.
 *
 * Without this a model retrained on a few hundred verified camera frames gets
 * better on that camera and forgets everything the original corpus taught it —
 * catastrophic forgetting, and it is not hypothetical for a dataset this small.
 *
 * No ratio is hardcoded and no default is claimed to be correct, because nothing
 * in this repository has measured what the right ratio is. The mix is a
 * parameter, it is recorded on the version, and different mixes are meant to be
 * benchmarked against each other rather than argued about.
 *
 * Base records keep their own `sessionKey`, so a base incident cannot be split
 * across train and test either, and they are re-split by the same hash so the
 * guarantee holds across the combined set.
 */
export function mixBaseRecords(
  reviewed: readonly DatasetRecord[],
  base: readonly DatasetRecord[],
  strategy: MixStrategy,
  ratios: BuilderOptions['splitRatios'] = DEFAULT_BUILDER_OPTIONS.splitRatios,
): { records: DatasetRecord[]; usedBase: number } {
  // Kept for callers of the old API; published base splits are never rehashed.
  void ratios;
  const currentIds = new Set(reviewed.map((record) => record.sampleId));
  const uniqueBase = new Map<string, DatasetRecord>();
  for (const record of base) {
    if (currentIds.has(record.sampleId)) continue;
    const previous = uniqueBase.get(record.sampleId);
    if (previous && canonicalJson(previous) !== canonicalJson(record)) {
      throw new DatasetConflictError('[dataset] Contradictory base records', [record.sampleId]);
    }
    uniqueBase.set(record.sampleId, record);
  }
  const tagged = [...uniqueBase.values()].map((record) => ({
    ...record,
    origin: 'base' as const,
    split: record.split,
  }));
  let selected = tagged;
  if (strategy.mode === 'capped') {
    const ratio = strategy.baseToReviewedRatio ?? 0;
    const limit = Math.max(0, Math.floor(reviewed.length * ratio));
    // Sorted before slicing so "the first N base records" is the same N on every
    // run rather than whatever order the caller happened to pass.
    selected = [...tagged].sort((a, b) => a.sampleId.localeCompare(b.sampleId)).slice(0, limit);
  }
  const records = [...reviewed, ...selected].sort((a, b) => a.sampleId.localeCompare(b.sampleId));
  return { records, usedBase: selected.length };
}

/**
 * Prove the split guarantee instead of trusting it.
 *
 * Called by the version writer before anything is persisted. A leak found here
 * fails the build; a leak found after training has already silently invalidated
 * every metric the model produced.
 */
export function findSplitLeakage(records: readonly DatasetRecord[]): Array<{ sessionKey: string; splits: Split[] }> {
  const splitsByKey = new Map<string, Set<Split>>();
  for (const record of records) {
    const splits = splitsByKey.get(record.sessionKey) ?? new Set<Split>();
    splits.add(record.split);
    splitsByKey.set(record.sessionKey, splits);
  }
  const leaks: Array<{ sessionKey: string; splits: Split[] }> = [];
  for (const [sessionKey, splits] of splitsByKey) {
    if (splits.size > 1) leaks.push({ sessionKey, splits: [...splits].sort() });
  }
  return leaks.sort((a, b) => a.sessionKey.localeCompare(b.sessionKey));
}
