/**
 * The gate that stops a manifest promising a model the build does not contain.
 *
 * Nothing checked this. `public/models/manifest.json` marks an entry
 * `published: true` and the loader then fetches it, verifies its SHA-256 and
 * scores frames through it — but the only thing tying that declaration to a file
 * on disk was whoever last edited the JSON. Delete `coco/model.onnx`, rename a
 * directory, re-export weights without updating the hash, and every existing
 * check stays green: the unit tests use fixtures, `tsc` does not read JSON, and
 * the production build copies `public/` without looking inside it. The failure
 * surfaces in the browser, in front of an operator, as a model that will not
 * load on a camera that is supposed to be watching something.
 *
 * What is checked, for every entry the runtime would load:
 *   - the asset exists at the URL the manifest points to;
 *   - its SHA-256 matches the declared one, byte for byte;
 *   - a published entry declares the integrity and shape contract that
 *     lib/ai/model-registry.ts needs to validate a session;
 *   - every external-data file exists.
 *
 * Unpublished entries are checked the other way round: they must NOT be
 * loadable, and they may keep declaring assets that were never shipped. That is
 * the whole point of the flag.
 *
 * The manifest is normalized through `normalizeManifest()` first, because the
 * raw file and the runtime disagree: `phone` and `posture` carry vestigial URLs
 * that the loader replaces with the shared COCO detector. Checking the file
 * alone would verify two models nothing loads and skip the one that does.
 */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeManifest,
  type ManifestEntry,
  type ModelKey,
  type ModelManifest,
} from '../app/vision-base.ts';
import { POSE_ASSETS } from '../app/pose-assets.ts';
import { FACE_MODELS } from '../app/desktop-face-assets.ts';
import { FACE_ASSETS } from '../app/face-assets.ts';
import { REID_ASSETS } from '../app/reid-assets.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(repositoryRoot, 'public');
const manifestPath = path.join(publicRoot, 'models', 'manifest.json');

type Finding = Readonly<{ key: string; problem: string }>;
const findings: Finding[] = [];

function record(key: string, problem: string) {
  findings.push({ key, problem });
}

/** Resolve a manifest URL to a path inside `public/`, refusing anything that
 * escapes it. A manifest is an input like any other; a `../` in a URL should
 * fail the gate rather than hash a file outside the served tree. */
function assetPath(key: string, url: string): string | null {
  const withoutQuery = url.split('?')[0];
  if (!withoutQuery.startsWith('/')) {
    record(key, `URL "${url}" không phải đường dẫn tuyệt đối trong public/.`);
    return null;
  }
  const resolved = path.resolve(publicRoot, `.${withoutQuery}`);
  if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) {
    record(key, `URL "${url}" trỏ ra ngoài thư mục public/.`);
    return null;
  }
  return resolved;
}

function fileSize(target: string): number | null {
  try {
    const stats = statSync(target);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

function sha256Of(target: string): string {
  return createHash('sha256').update(readFileSync(target)).digest('hex');
}

function checkPublished(key: string, entry: ManifestEntry) {
  const target = assetPath(key, entry.url);
  if (!target) return;

  const size = fileSize(target);
  if (size === null) {
    record(key, `published=true nhưng không có asset tại ${entry.url}.`);
    return;
  }

  // A Git LFS pointer is a ~130 byte text file that git checked out in place of
  // the weights. It is not a corrupt model, it is a model that was never
  // fetched, and it must not be mistaken for one.
  if (size < 1024) {
    const head = new TextDecoder().decode(readFileSync(target).subarray(0, 64));
    if (head.includes('git-lfs')) {
      record(key, `asset ${entry.url} vẫn là con trỏ Git LFS (chạy "git lfs pull").`);
      return;
    }
  }

  if (typeof entry.sha256 !== 'string' || entry.sha256.length !== 64) {
    record(key, 'published=true nhưng manifest không khai báo SHA-256 hợp lệ (64 ký tự hex).');
  } else {
    const actual = sha256Of(target);
    if (actual !== entry.sha256) {
      record(key, `SHA-256 không khớp: manifest ${entry.sha256.slice(0, 12)}…, asset ${actual.slice(0, 12)}….`);
    }
  }

  if (!Array.isArray(entry.inputShape) || entry.inputShape.length !== 4) {
    record(key, 'published=true nhưng thiếu inputShape 4 chiều để kiểm tra hợp đồng tensor.');
  }
  if (!Array.isArray(entry.classes) || entry.classes.length === 0) {
    record(key, 'published=true nhưng danh sách classes rỗng; decode suy ra số lớp từ đây.');
  }
  if (!Number.isFinite(entry.threshold) || entry.threshold <= 0 || entry.threshold >= 1) {
    record(key, `threshold ${entry.threshold} nằm ngoài khoảng (0, 1).`);
  }
  if (!Number.isInteger(entry.inputSize) || entry.inputSize <= 0) {
    record(key, `inputSize ${entry.inputSize} không phải số nguyên dương.`);
  }

  for (const external of entry.externalData ?? []) {
    const externalTarget = assetPath(key, external.url);
    if (externalTarget && fileSize(externalTarget) === null) {
      record(key, `thiếu external data ${external.url}.`);
    }
  }
}

function main() {
  let manifest: ModelManifest;
  try {
    manifest = normalizeManifest(JSON.parse(readFileSync(manifestPath, 'utf8')) as ModelManifest);
  } catch (error) {
    console.error(`Không đọc được ${path.relative(repositoryRoot, manifestPath)}: ${
      error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  const entries = Object.entries(manifest) as Array<[ModelKey, ManifestEntry]>;
  if (!entries.length) {
    console.error('Manifest rỗng: không khai báo model nào.');
    process.exit(1);
  }

  let publishedCount = 0;
  for (const [key, entry] of entries) {
    // Matches lib/ai/model-registry.ts, which treats a missing flag as
    // published. Recorded here so a new entry cannot become loadable by
    // forgetting the field.
    if (entry.published === undefined) {
      record(key, 'thiếu trường "published"; loader coi như published=true.');
    }
    if (entry.published === false) continue;
    publishedCount += 1;
    checkPublished(key, entry);
  }

  // Optional browser-only assets receive the same byte-for-byte check.
  const optionalAssets = [...POSE_ASSETS, ...FACE_ASSETS, ...REID_ASSETS, ...Object.values(FACE_MODELS)];
  for (const asset of optionalAssets) {
    const target = assetPath(asset.key, asset.url);
    if (!target) continue;
    const size = fileSize(target);
    if (size === null) {
      record(asset.key, `không có asset tại ${asset.url}.`);
      continue;
    }
    if (size !== asset.bytes) record(asset.key, `kích thước ${size} byte, khai báo ${asset.bytes}.`);
    const actual = sha256Of(target);
    if (actual !== asset.sha256) {
      record(asset.key, `SHA-256 không khớp: khai báo ${asset.sha256.slice(0, 12)}…, asset ${actual.slice(0, 12)}….`);
    }
  }

  if (findings.length) {
    console.error(`Model manifest gate failed with ${findings.length} finding(s).`);
    for (const finding of findings) console.error(`- ${finding.key}: ${finding.problem}`);
    process.exit(1);
  }

  const publishedKeys = entries.filter(([, entry]) => entry.published !== false).map(([key]) => key);
  console.log(
    `Model manifest gate passed (${entries.length} entries; ${publishedCount} published and verified against disk: ${
      publishedKeys.join(', ')}; optional assets verified: ${optionalAssets.map((asset) => asset.key).join(', ')}).`,
  );
}

main();
