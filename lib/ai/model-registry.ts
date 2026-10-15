/**
 * What the runtime is actually able to run, decided from the manifest rather than
 * from hope.
 *
 * `public/models/manifest.json` declares five models; two binaries exist on disk.
 * The loader nonetheless tried to fetch `phoneFallback`, whose 117 external-data
 * files have never been published, on every start — costing a failed request per
 * session and producing a "chưa tải được" line that reads like a transient
 * network problem rather than an asset that was never shipped.
 *
 * A model is loadable only if the manifest says it is published and declares the
 * integrity and shape contract needed to check what comes back. Everything else
 * is reported unavailable with the reason, which is a different statement from
 * "failed to load".
 */

import type { ModelKey, ModelManifest, ManifestEntry } from '../../app/vision.ts';

export type ModelIntegrity = 'verified' | 'undeclared';

export type ModelAvailability = Readonly<{
  key: ModelKey;
  /** Safe to attempt a load. False means do not fetch it at all. */
  loadable: boolean;
  reason: string;
  url: string;
  /** Expected SHA-256 of the ONNX file. Null means the manifest does not declare
   * one, which is reported rather than ignored: an unverified artefact cannot
   * identify the metrics produced with it. */
  sha256: string | null;
  expectedInputShape: readonly number[] | null;
  expectedClassCount: number;
  inputSize: number;
  /** Detector output [1, 4 + classes, points] or classifier output [1, classes]. */
  task: 'detect' | 'classify';
}>;

export type ModelRegistry = Readonly<{
  models: Readonly<Record<string, ModelAvailability>>;
  loadable: readonly ModelKey[];
  unavailable: readonly ModelKey[];
  /** Models that will be loaded without an integrity check, so a caller can say
   * so out loud instead of implying the weights were verified. */
  unverified: readonly ModelKey[];
}>;

/** Extra manifest fields this module reads. Optional so an older manifest still
 * parses, but their absence is always reported. */
export type ManifestIntegrity = Readonly<{
  published?: boolean;
  unavailableReason?: string;
  sha256?: string;
  inputShape?: readonly number[];
}>;

export function resolveModelRegistry(manifest: ModelManifest): ModelRegistry {
  const models: Record<string, ModelAvailability> = {};
  const loadable: ModelKey[] = [];
  const unavailable: ModelKey[] = [];
  const unverified: ModelKey[] = [];

  for (const [rawKey, spec] of Object.entries(manifest)) {
    const key = rawKey as ModelKey;
    const extra = spec as ManifestEntry & ManifestIntegrity;
    const published = extra.published !== false;
    const sha256 = typeof extra.sha256 === 'string' && extra.sha256.length === 64 ? extra.sha256 : null;
    const entry: ModelAvailability = {
      key,
      loadable: published,
      reason: published
        ? sha256
          ? 'Đã xuất bản, có hash để kiểm tra toàn vẹn.'
          : 'Đã xuất bản nhưng manifest không khai báo SHA-256, không kiểm tra được toàn vẹn.'
        : extra.unavailableReason
          || 'Không có trong bản build: manifest khai báo published=false.',
      url: spec.url,
      sha256,
      expectedInputShape: extra.inputShape ?? null,
      expectedClassCount: spec.classes.length,
      inputSize: spec.inputSize,
      task: spec.task === 'classify' ? 'classify' : 'detect',
    };
    models[key] = entry;
    if (published) {
      loadable.push(key);
      if (!sha256) unverified.push(key);
    } else {
      unavailable.push(key);
    }
  }

  return {
    models,
    loadable: loadable.sort(),
    unavailable: unavailable.sort(),
    unverified: unverified.sort(),
  };
}

export type ContractViolation = Readonly<{ field: string; expected: string; actual: string }>;

/** Check a loaded session against what the manifest promised, before any frame is
 * scored through it.
 *
 * A model whose input is a different size, or whose output has a different number
 * of class channels, does not fail loudly: it produces boxes in the wrong place
 * at plausible-looking confidences. The decode in app/vision.ts derives the class
 * count from `spec.classes.length`, so a mismatch there silently reinterprets the
 * tensor. */
export function validateSessionContract(
  availability: ModelAvailability,
  session: Readonly<{ inputNames: readonly string[]; outputNames: readonly string[] }>,
  probe?: Readonly<{ inputShape?: readonly number[]; outputDims?: readonly number[] }>,
): ContractViolation[] {
  const violations: ContractViolation[] = [];
  if (!session.inputNames.length) {
    violations.push({ field: 'inputNames', expected: 'at least one input', actual: 'none' });
  }
  if (!session.outputNames.length) {
    violations.push({ field: 'outputNames', expected: 'at least one output', actual: 'none' });
  }
  const expectedShape = availability.expectedInputShape;
  const actualShape = probe?.inputShape;
  if (expectedShape && actualShape && !sameShape(expectedShape, actualShape)) {
    violations.push({
      field: 'inputShape',
      expected: expectedShape.join('x'),
      actual: actualShape.join('x'),
    });
  }
  const outputDims = probe?.outputDims;
  if (outputDims && availability.task === 'classify') {
    // A classifier answers one probability per class; a different count would
    // shift every index app/phone-verifier.ts reads.
    if (outputDims.length !== 2) {
      violations.push({ field: 'outputRank', expected: '2', actual: String(outputDims.length) });
    } else {
      if (outputDims[0] !== 1) {
        violations.push({ field: 'outputBatch', expected: '1', actual: String(outputDims[0]) });
      }
      if (outputDims[1] !== availability.expectedClassCount) {
        violations.push({
          field: 'outputClasses',
          expected: String(availability.expectedClassCount),
          actual: String(outputDims[1]),
        });
      }
    }
  } else if (outputDims) {
    if (outputDims.length !== 3) {
      violations.push({ field: 'outputRank', expected: '3', actual: String(outputDims.length) });
    } else {
      // Channel-first [1, classes+4, points] or channel-last [1, points, classes+4].
      const attributes = Math.min(outputDims[1], outputDims[2]);
      const required = availability.expectedClassCount + 4;
      if (attributes < required) {
        violations.push({
          field: 'outputAttributes',
          expected: `>= ${required} (${availability.expectedClassCount} classes + 4 box values)`,
          actual: String(attributes),
        });
      }
    }
  }
  return violations;
}

function sameShape(left: readonly number[], right: readonly number[]) {
  if (left.length !== right.length) return false;
  // A dynamic dimension is declared as 0 or a negative placeholder; it matches
  // anything, because the exporter left it free on purpose.
  return left.every((value, index) => value <= 0 || right[index] <= 0 || value === right[index]);
}

export function describeRegistry(registry: ModelRegistry): string {
  const parts: string[] = [];
  if (registry.loadable.length) parts.push(`sẵn có: ${registry.loadable.join(', ')}`);
  if (registry.unavailable.length) parts.push(`không có trong bản build: ${registry.unavailable.join(', ')}`);
  if (registry.unverified.length) parts.push(`chưa kiểm tra hash: ${registry.unverified.join(', ')}`);
  return parts.join(' · ') || 'không có model nào được khai báo';
}
