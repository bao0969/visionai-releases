/**
 * Whether a candidate is allowed to go any further.
 *
 * The gate compares a candidate against the model currently in production, on
 * the same dataset version, and fails closed. Three properties matter more than
 * the particular rules:
 *
 *  1. **A missing measurement is a failure, never a pass.** No metric means
 *     nothing was measured, and a gate that shrugs at absent data is a gate that
 *     passes any candidate whose benchmark crashed.
 *  2. **A candidate is compared against production, not against a fixed
 *     target.** "Precision 0.71" says nothing on its own; "precision 0.71 where
 *     production gets 0.78" says the thing that matters.
 *  3. **Per-camera regressions are visible.** A candidate that gains three
 *     points on CAM-01 and loses fifteen on CAM-02 has a better global average
 *     and is worse. `cameraRegressionRules` is why that fails.
 *
 * The thresholds are configuration, not findings. Nothing in this repository has
 * measured what tolerance is appropriate, so the defaults are conservative and
 * are labelled as assumptions rather than presented as tuned values.
 */

export type MetricSet = Readonly<{
  precision: number;
  recall: number;
  f1: number;
  falsePositives: number;
  falseNegatives: number;
  /** Milliseconds per frame, where the runner measured it. */
  latencyMs?: number;
  /** Bytes on disk. */
  modelBytes?: number;
  /** Per-camera breakdown. A global average hides exactly the regressions that
   * matter most on a multi-camera install. */
  byCamera?: Readonly<Record<string, Readonly<{ precision: number; recall: number; f1: number }>>>;
}>;

export type GateConfig = Readonly<{
  /** How much precision a candidate may give up. Not a finding — an assumption,
   * chosen conservatively until there is data to choose better. */
  precisionTolerance: number;
  /** Recall is not allowed to fall at all by default: a missed knife is the
   * failure this system exists to avoid, and trading recall for a tidier
   * precision number is the wrong trade for a safety alert. */
  recallTolerance: number;
  /** A candidate may not raise false positives by more than this multiple of
   * production's. Operators stop trusting a system that cries wolf. */
  maxFalsePositiveRatio: number;
  latencyBudgetMs: number | null;
  modelSizeBudgetBytes: number | null;
  /** Per-camera F1 may not fall by more than this on any single camera. */
  maxPerCameraF1Drop: number;
  /** Below this many test samples, the gate refuses to rule at all rather than
   * ruling on noise. */
  minimumTestSamples: number;
}>;

export const DEFAULT_GATE_CONFIG: GateConfig = Object.freeze({
  precisionTolerance: 0.02,
  recallTolerance: 0,
  maxFalsePositiveRatio: 1.1,
  latencyBudgetMs: null,
  modelSizeBudgetBytes: null,
  maxPerCameraF1Drop: 0.05,
  minimumTestSamples: 50,
});

export type GateCheck = Readonly<{
  rule: string;
  passed: boolean;
  detail: string;
}>;

export type GateResult = Readonly<{
  /** `passed` only when every check passed. `not_evaluated` when the inputs
   * could not support a decision — distinct from `failed`, because "we could not
   * tell" and "it is worse" call for different responses. */
  verdict: 'passed' | 'failed' | 'not_evaluated';
  checks: readonly GateCheck[];
  reason: string;
}>;

export type GateInput = Readonly<{
  production: MetricSet | null;
  candidate: MetricSet | null;
  testSampleCount: number;
  /** Whether the dataset the comparison ran on contained real camera footage.
   * Does not affect pass/fail; it is carried into the result's reason so a pass
   * cannot be quoted as a CCTV result when it is not one. */
  containsRealCctv: boolean;
}>;

function round(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : 'n/a';
}

/**
 * Evaluate a candidate against production.
 *
 * Returns `not_evaluated` rather than `failed` when there is nothing to compare,
 * so an operator can tell "the benchmark did not run" apart from "the model is
 * worse". Both block promotion; only one of them is the model's fault.
 */
export function evaluatePromotionGate(
  input: GateInput,
  config: Partial<GateConfig> = {},
): GateResult {
  const settings = { ...DEFAULT_GATE_CONFIG, ...config };

  if (!input.candidate) {
    return { verdict: 'not_evaluated', checks: [], reason: 'ứng viên chưa có kết quả benchmark' };
  }
  if (!input.production) {
    // Without a production baseline there is no comparison, and "better than
    // nothing" is not a standard to promote against.
    return { verdict: 'not_evaluated', checks: [], reason: 'không có chỉ số của mô hình production để so sánh' };
  }
  if (input.testSampleCount < settings.minimumTestSamples) {
    return {
      verdict: 'not_evaluated',
      checks: [],
      reason: `tập test chỉ có ${input.testSampleCount}/${settings.minimumTestSamples} mẫu, không đủ để kết luận`,
    };
  }

  const production = input.production;
  const candidate = input.candidate;
  const checks: GateCheck[] = [];

  const precisionFloor = production.precision - settings.precisionTolerance;
  checks.push({
    rule: 'precision',
    passed: candidate.precision >= precisionFloor,
    detail: `ứng viên ${round(candidate.precision)} so với sàn ${round(precisionFloor)} (production ${round(production.precision)})`,
  });

  const recallFloor = production.recall - settings.recallTolerance;
  checks.push({
    rule: 'recall',
    passed: candidate.recall >= recallFloor,
    detail: `ứng viên ${round(candidate.recall)} so với sàn ${round(recallFloor)} (production ${round(production.recall)})`,
  });

  // Ratio rather than absolute count, so the rule means the same thing on a test
  // set of 50 and one of 5,000.
  const falsePositiveCeiling = production.falsePositives * settings.maxFalsePositiveRatio;
  checks.push({
    rule: 'false_positives',
    passed: candidate.falsePositives <= falsePositiveCeiling,
    detail: `ứng viên ${candidate.falsePositives} so với trần ${falsePositiveCeiling.toFixed(1)} (production ${production.falsePositives})`,
  });

  if (settings.latencyBudgetMs !== null) {
    const latency = candidate.latencyMs;
    checks.push({
      rule: 'latency',
      // Unmeasured is not within budget. A model whose speed nobody checked
      // cannot be certified as fast enough.
      passed: typeof latency === 'number' && Number.isFinite(latency) && latency <= settings.latencyBudgetMs,
      detail: typeof latency === 'number'
        ? `${latency.toFixed(1)}ms so với ngân sách ${settings.latencyBudgetMs}ms`
        : 'chưa đo được độ trễ',
    });
  }

  if (settings.modelSizeBudgetBytes !== null) {
    const bytes = candidate.modelBytes;
    checks.push({
      rule: 'model_size',
      passed: typeof bytes === 'number' && Number.isFinite(bytes) && bytes <= settings.modelSizeBudgetBytes,
      detail: typeof bytes === 'number'
        ? `${bytes} B so với ngân sách ${settings.modelSizeBudgetBytes} B`
        : 'chưa biết kích thước mô hình',
    });
  }

  checks.push(...cameraRegressionChecks(production, candidate, settings.maxPerCameraF1Drop));

  const failed = checks.filter((check) => !check.passed);
  const domain = input.containsRealCctv
    ? 'đo trên dữ liệu có cảnh quay camera thật'
    : 'đo trên dữ liệu KHÔNG phải cảnh quay CCTV thật — không được coi là độ chính xác CCTV';
  return {
    verdict: failed.length ? 'failed' : 'passed',
    checks,
    reason: failed.length
      ? `${failed.length} tiêu chí không đạt: ${failed.map((check) => check.rule).join(', ')} · ${domain}`
      : `tất cả tiêu chí đạt · ${domain}`,
  };
}

/**
 * One check per camera the two models share.
 *
 * A candidate that gains on one camera and loses badly on another has a better
 * global average and is a worse model to deploy. Cameras production has metrics
 * for but the candidate does not are failures, not omissions: an unmeasured
 * camera is an unknown, and unknowns do not pass a gate.
 */
export function cameraRegressionChecks(
  production: MetricSet,
  candidate: MetricSet,
  maxDrop: number,
): GateCheck[] {
  const productionByCamera = production.byCamera;
  if (!productionByCamera) return [];
  const checks: GateCheck[] = [];
  for (const cameraId of Object.keys(productionByCamera).sort()) {
    const before = productionByCamera[cameraId];
    const after = candidate.byCamera?.[cameraId];
    if (!after) {
      checks.push({
        rule: `camera:${cameraId}`,
        passed: false,
        detail: 'ứng viên không có chỉ số cho camera này nên không thể kết luận',
      });
      continue;
    }
    const drop = before.f1 - after.f1;
    checks.push({
      rule: `camera:${cameraId}`,
      passed: drop <= maxDrop,
      detail: `F1 ${round(before.f1)} → ${round(after.f1)} (giảm ${round(Math.max(0, drop))}, tối đa ${round(maxDrop)})`,
    });
  }
  return checks;
}

/** A one-line summary for a UI or a log. Never says "better" without saying on
 * what — a gate result read out of context is how a stock-photo benchmark
 * becomes a CCTV claim. */
export function describeGateResult(result: GateResult): string {
  const verdict = {
    passed: 'ĐẠT',
    failed: 'KHÔNG ĐẠT',
    not_evaluated: 'CHƯA ĐÁNH GIÁ',
  }[result.verdict];
  return `${verdict} — ${result.reason}`;
}
