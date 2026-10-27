/**
 * Build an immutable dataset version from reviewed candidates.
 *
 *   pnpm run ai:dataset:build -- --out datasets/active-learning [--dry-run]
 *
 * Reads the candidate store, applies the review semantics in
 * lib/ai-review/dataset-builder.ts, and writes a numbered version that can never
 * be rebuilt in place. Refuses to overwrite: if `dataset-v0003` exists, the next
 * build is `dataset-v0004`, so "candidate B beat candidate A on v0003" stays a
 * comparison rather than two numbers about two different things.
 *
 * Writes nothing outside `--out`, touches no model asset, and never reaches the
 * production model directory. A failure here is a failure of a side channel; the
 * cameras are unaffected either way.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDatasetRecords,
  mixBaseRecords,
  DEFAULT_BUILDER_OPTIONS,
  type DatasetRecord,
  type MixStrategy,
  mergeProtectedAssignments,
  type ProtectedAssignment,
} from '../lib/ai-review/dataset-builder.ts';
import {
  createDatasetVersion,
  nextDatasetVersion,
  type DatasetManifest,
  verifyDatasetVersion,
  DatasetLeakageError,
} from '../lib/ai-review/dataset-version.ts';
import { exportReviewedCandidates } from '../lib/ai-review/candidate-store.ts';
import { publishDatasetVersion } from '../lib/ai-review/dataset-publication.ts';
import type { CandidateSample } from '../lib/ai-review/candidate.ts';

type Options = {
  out: string;
  dryRun: boolean;
  limit: number | undefined;
  baseFile: string | null;
  mix: MixStrategy;
  containsRealCctv: boolean;
};

function parseArgs(argv: readonly string[]): Options {
  const options: Options = {
    out: 'datasets/active-learning',
    dryRun: false,
    limit: undefined,
    baseFile: null,
    mix: { mode: 'natural' },
    containsRealCctv: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[index + 1];
    if (arg === '--out') { options.out = next(); index += 1; }
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--limit') {
      options.limit = Number(next());
      if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new TypeError('--limit must be a positive integer');
      index += 1;
    }
    else if (arg === '--base') { options.baseFile = next(); index += 1; }
    else if (arg === '--base-ratio') {
      options.mix = { mode: 'capped', baseToReviewedRatio: Number(next()) || 0 };
      index += 1;
    } else if (arg === '--contains-real-cctv') {
      // Never inferred. Every accuracy claim downstream is gated on this flag,
      // so it has to be something a person asserted on purpose.
      options.containsRealCctv = true;
    }
  }
  return options;
}

function gitValue(args: readonly string[], fallback: string): string {
  try {
    return execFileSync('git', [...args], { encoding: 'utf8' }).trim() || fallback;
  } catch {
    return fallback;
  }
}

/** Base records from a previous dataset version's JSONL. No --base is valid;
 * an explicitly named but missing or malformed base must stop the build. */
function readBaseRecords(file: string | null): DatasetRecord[] {
  if (!file) return [];
  if (!fs.existsSync(file)) {
    throw new Error(`[dataset] Không tìm thấy tệp cơ sở ${file}; không dựng một phiên bản thiếu dữ liệu.`);
  }
  const records: DatasetRecord[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (!row || !row.sample_id || !row.session_key || !['train', 'val', 'test'].includes(String(row.split))
        || !Array.isArray(row.ground_truth)) throw new TypeError('Invalid base record');
      records.push({
        sampleId: String(row.sample_id ?? ''),
        sessionKey: String(row.session_key ?? ''),
        split: row.split as DatasetRecord['split'],
        groundTruth: Array.isArray(row.ground_truth) ? row.ground_truth as string[] : [],
        polarity: row.polarity === 'negative' ? 'negative' : 'positive',
        ...(row.negative_for ? { negativeFor: String(row.negative_for) } : {}),
        groundTruthSource: (row.ground_truth_source ?? 'confirmed_prediction') as DatasetRecord['groundTruthSource'],
        origin: row.origin === 'reviewed_candidate' ? 'reviewed_candidate' : 'base',
        cameraId: String(row.camera_id ?? 'unknown'),
        capturedAt: String(row.captured_at ?? new Date(0).toISOString()),
        model: String(row.model ?? 'unknown'),
        modelVersion: String(row.model_version ?? 'unknown'),
        predictedLabel: String(row.predicted_label ?? ''),
        confidence: Number(row.confidence ?? 0),
        threshold: Number(row.threshold ?? 0),
        hardExampleReasons: (row.hard_example_reasons ?? []) as string[],
        conditions: (row.conditions ?? {}) as DatasetRecord['conditions'],
        evidence: (row.evidence ?? { thumbnailPresent: false, clipId: null }) as DatasetRecord['evidence'],
      });
    } catch { throw new Error(`[dataset] Dữ liệu nền có dòng không hợp lệ: ${file}`); }
  }
  return records.filter((record) => record.sampleId && record.sessionKey);
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));

  const exported = await exportReviewedCandidates(options.limit);
  const candidates: CandidateSample[] = exported.candidates;
  console.log(`[dataset] Loaded ${candidates.length}/${exported.total} reviewed samples; complete=${exported.complete}`);
  if (!candidates.length) {
    console.error('[dataset] Chưa có mẫu nào được con người duyệt. Không tạo phiên bản dữ liệu rỗng.');
    return 1;
  }

  const base = readBaseRecords(options.baseFile);
  const protectedSources: ProtectedAssignment[][] = [base];
  // Published versions pin holdouts even when --base was not supplied.
  if (fs.existsSync(options.out)) {
    for (const entry of fs.readdirSync(options.out, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^dataset-v[0-9]+$/.test(entry.name)) continue;
      const directory = path.join(options.out, entry.name);
      const manifestFile = path.join(directory, 'manifest.json');
      if (!fs.existsSync(manifestFile)) continue; // Not committed: an interrupted build.
      const priorRecords = readBaseRecords(path.join(directory, 'records.jsonl'));
      const priorManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as DatasetManifest;
      const check = verifyDatasetVersion({ manifest: priorManifest, records: priorRecords });
      if (!check.ok) throw new Error(`[dataset] Published version ${entry.name} is corrupt: ${check.reason}`);
      protectedSources.push(priorRecords);
    }
  }
  const pinned = mergeProtectedAssignments(protectedSources);
  const built = buildDatasetRecords(candidates, {}, pinned);
  const mixed = base.length
    ? mixBaseRecords(built.records, base, options.mix)
    : { records: built.records, usedBase: 0 };

  fs.mkdirSync(options.out, { recursive: true });
  const existing = fs.readdirSync(options.out, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const datasetVersion = nextDatasetVersion(existing);

  let version;
  try {
    version = createDatasetVersion(mixed.records, {
      datasetVersion,
      createdAt: new Date().toISOString(),
      sourceBranch: gitValue(['rev-parse', '--abbrev-ref', 'HEAD'], 'unknown'),
      sourceCommit: gitValue(['rev-parse', 'HEAD'], 'unknown'),
      selectionPolicyVersion: DEFAULT_BUILDER_OPTIONS.selectionPolicyVersion,
      mixStrategy: options.mix,
      baseDataset: options.baseFile,
      duplicatesSuppressed: built.duplicatesSuppressed,
      containsRealCctv: options.containsRealCctv,
    });
  } catch (error) {
    if (error instanceof DatasetLeakageError) {
      // Fatal rather than a warning: a test set sharing an incident with the
      // training set produces metrics that look good and mean nothing.
      console.error(error.message);
      for (const leak of error.leaks.slice(0, 10)) {
        console.error(`  ${leak.sessionKey} → ${leak.splits.join(', ')}`);
      }
      return 1;
    }
    throw error;
  }

  version = { ...version, manifest: { ...version.manifest,
    reviewedExport: { loaded: candidates.length, available: exported.total, complete: exported.complete },
  } };
  const check = verifyDatasetVersion(version);
  if (!check.ok) {
    console.error(`[dataset] Phiên bản vừa dựng không tự kiểm chứng được: ${check.reason}`);
    return 1;
  }

  const { manifest } = version;
  console.log(`${manifest.datasetVersion}  (${manifest.sampleCount} mẫu)`);
  console.log(`  split        train ${manifest.trainCount} · val ${manifest.valCount} · test ${manifest.testCount}`);
  console.log(`  classes      ${manifest.classes.join(', ') || '—'}`);
  console.log(`  cameras      ${manifest.cameraIds.join(', ') || '—'}`);
  console.log(`  positives    ${JSON.stringify(manifest.distribution.positives)}`);
  console.log(`  hard negs    ${JSON.stringify(manifest.distribution.negatives)}`);
  console.log(`  base rows    ${mixed.usedBase} (${manifest.mixStrategy.mode})`);
  console.log(`  duplicates   ${manifest.duplicatesSuppressed} suppressed`);
  console.log(`  unusable     ${built.unusable.length} reviewed sample(s) resolved to no label`);
  console.log(`  balancing    ${manifest.balancingStrategy}`);
  console.log(`  real CCTV    ${manifest.containsRealCctv ? 'yes' : 'NO — no CCTV accuracy claim may be made from this'}`);
  console.log(`  contentHash  ${manifest.contentHash}`);

  if (options.dryRun) {
    console.log('\n[dataset] --dry-run: không ghi tệp nào.');
    return 0;
  }

  const target = publishDatasetVersion(options.out, version,
    built.unusable.length ? built.unusable.map((row) => JSON.stringify(row)).join('\n') + '\n' : undefined);
  console.log(`\n[dataset] Đã ghi ${target}`);
  return 0;
}

main().then((code) => process.exit(code)).catch((error) => {
  // A dataset build is a side channel. It fails loudly here and affects nothing
  // that is running.
  console.error('[dataset] Dựng dữ liệu thất bại.', error instanceof Error ? error.message : error);
  process.exit(1);
});
