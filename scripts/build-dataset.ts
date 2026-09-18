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
} from '../lib/ai-review/dataset-builder.ts';
import {
  createDatasetVersion,
  nextDatasetVersion,
  serializeDatasetVersion,
  verifyDatasetVersion,
  DatasetLeakageError,
} from '../lib/ai-review/dataset-version.ts';
import { listCandidates } from '../lib/ai-review/candidate-store.ts';
import type { CandidateSample } from '../lib/ai-review/candidate.ts';

type Options = {
  out: string;
  dryRun: boolean;
  limit: number;
  baseFile: string | null;
  mix: MixStrategy;
  containsRealCctv: boolean;
};

function parseArgs(argv: readonly string[]): Options {
  const options: Options = {
    out: 'datasets/active-learning',
    dryRun: false,
    limit: 200,
    baseFile: null,
    mix: { mode: 'natural' },
    containsRealCctv: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[index + 1];
    if (arg === '--out') { options.out = next(); index += 1; }
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--limit') { options.limit = Number(next()) || options.limit; index += 1; }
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

/** Base records from a previous dataset version's JSONL, so the corpus the
 * model already learned can be carried forward. Missing is not fatal: a first
 * build legitimately has no base. */
function readBaseRecords(file: string | null): DatasetRecord[] {
  if (!file) return [];
  if (!fs.existsSync(file)) {
    console.warn(`[dataset] Không tìm thấy tệp cơ sở ${file}; bỏ qua phần dữ liệu nền.`);
    return [];
  }
  const records: DatasetRecord[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      records.push({
        sampleId: String(row.sample_id ?? ''),
        sessionKey: String(row.session_key ?? ''),
        split: 'train',
        groundTruth: Array.isArray(row.ground_truth) ? row.ground_truth as string[] : [],
        polarity: row.polarity === 'negative' ? 'negative' : 'positive',
        ...(row.negative_for ? { negativeFor: String(row.negative_for) } : {}),
        groundTruthSource: (row.ground_truth_source ?? 'confirmed_prediction') as DatasetRecord['groundTruthSource'],
        origin: 'base',
        cameraId: String(row.camera_id ?? 'unknown'),
        capturedAt: String(row.captured_at ?? new Date(0).toISOString()),
        model: String(row.model ?? 'unknown'),
        modelVersion: String(row.model_version ?? 'unknown'),
        predictedLabel: String(row.predicted_label ?? ''),
        confidence: Number(row.confidence ?? 0),
        threshold: Number(row.threshold ?? 0),
        hardExampleReasons: [],
        conditions: (row.conditions ?? {}) as DatasetRecord['conditions'],
        evidence: { thumbnailPresent: false, clipId: null },
      });
    } catch {
      // A malformed line is skipped and counted by the shortfall in the
      // manifest rather than silently corrupting the version.
    }
  }
  return records.filter((record) => record.sampleId && record.sessionKey);
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));

  // Reviewed rows only, per status, so a pending sample is never even loaded.
  const [accepted, rejected] = await Promise.all([
    listCandidates({ status: 'accepted', limit: options.limit }),
    listCandidates({ status: 'rejected', limit: options.limit }),
  ]);
  const candidates: CandidateSample[] = [...accepted, ...rejected];
  if (!candidates.length) {
    console.error('[dataset] Chưa có mẫu nào được con người duyệt. Không tạo phiên bản dữ liệu rỗng.');
    return 1;
  }

  const built = buildDatasetRecords(candidates);
  const base = readBaseRecords(options.baseFile);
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

  const target = path.join(options.out, datasetVersion);
  if (fs.existsSync(target)) {
    // Belt and braces next to nextDatasetVersion: a version is written once.
    console.error(`[dataset] ${target} đã tồn tại. Phiên bản dữ liệu là bất biến và không được ghi đè.`);
    return 1;
  }
  const files = serializeDatasetVersion(version);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'manifest.json'), files.manifestJson, 'utf8');
  fs.writeFileSync(path.join(target, 'records.jsonl'), files.recordsJsonl, 'utf8');
  if (built.unusable.length) {
    fs.writeFileSync(
      path.join(target, 'unusable.jsonl'),
      built.unusable.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf8',
    );
  }
  console.log(`\n[dataset] Đã ghi ${target}`);
  return 0;
}

main().then((code) => process.exit(code)).catch((error) => {
  // A dataset build is a side channel. It fails loudly here and affects nothing
  // that is running.
  console.error('[dataset] Dựng dữ liệu thất bại.', error instanceof Error ? error.message : error);
  process.exit(1);
});
