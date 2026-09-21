import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeGateResult,
  evaluatePromotionGate,
  DEFAULT_GATE_CONFIG,
  type MetricSet,
} from './promotion-gate.ts';

const PRODUCTION: MetricSet = {
  precision: 0.80, recall: 0.70, f1: 0.75, falsePositives: 20, falseNegatives: 30,
};

function gate(candidate: Partial<MetricSet>, over: Partial<Parameters<typeof evaluatePromotionGate>[0]> = {}, config = {}) {
  return evaluatePromotionGate({
    production: PRODUCTION,
    candidate: { ...PRODUCTION, ...candidate },
    testSampleCount: 500,
    containsRealCctv: false,
    ...over,
  }, config);
}

const failedRules = (result: ReturnType<typeof evaluatePromotionGate>) =>
  result.checks.filter((check) => !check.passed).map((check) => check.rule);

/* -- missing measurements never pass -------------------------------------- */

test('a candidate with no metrics is not evaluated, and certainly not passed', () => {
  const result = evaluatePromotionGate({
    production: PRODUCTION, candidate: null, testSampleCount: 500, containsRealCctv: false,
  });
  assert.equal(result.verdict, 'not_evaluated');
  assert.notEqual(result.verdict, 'passed');
});

test('without a production baseline there is nothing to compare against', () => {
  // "Better than nothing" is not a standard to promote against.
  const result = evaluatePromotionGate({
    production: null, candidate: PRODUCTION, testSampleCount: 500, containsRealCctv: false,
  });
  assert.equal(result.verdict, 'not_evaluated');
  assert.match(result.reason, /production/);
});

test('too few test samples means no ruling rather than a ruling on noise', () => {
  const result = gate({}, { testSampleCount: DEFAULT_GATE_CONFIG.minimumTestSamples - 1 });
  assert.equal(result.verdict, 'not_evaluated');
  assert.match(result.reason, /không đủ để kết luận/);
});

test('"not evaluated" is distinct from "failed"', () => {
  // Both block promotion, but only one of them is the model's fault, and an
  // operator needs to know which.
  const notEvaluated = evaluatePromotionGate({
    production: PRODUCTION, candidate: null, testSampleCount: 500, containsRealCctv: false,
  });
  const failed = gate({ recall: 0.40 });
  assert.equal(notEvaluated.verdict, 'not_evaluated');
  assert.equal(failed.verdict, 'failed');
});

/* -- the comparison itself ------------------------------------------------ */

test('a candidate matching production passes', () => {
  assert.equal(gate({}).verdict, 'passed');
});

test('a small precision dip is tolerated, a large one is not', () => {
  assert.equal(gate({ precision: 0.79 }).verdict, 'passed');
  assert.equal(gate({ precision: 0.70 }).verdict, 'failed');
  assert.deepEqual(failedRules(gate({ precision: 0.70 })), ['precision']);
});

test('recall is not allowed to fall at all by default', () => {
  // A missed knife is the failure this system exists to avoid; trading recall
  // for a tidier precision number is the wrong trade for a safety alert.
  assert.equal(DEFAULT_GATE_CONFIG.recallTolerance, 0);
  assert.equal(gate({ recall: 0.69 }).verdict, 'failed');
  assert.equal(gate({ recall: 0.70 }).verdict, 'passed');
  assert.equal(gate({ recall: 0.85 }).verdict, 'passed');
});

test('a flood of new false positives fails even when precision looks fine', () => {
  // Operators stop trusting a system that cries wolf.
  const result = gate({ falsePositives: 60 });
  assert.equal(result.verdict, 'failed');
  assert.ok(failedRules(result).includes('false_positives'));
});

test('several regressions are all reported, not just the first', () => {
  const result = gate({ precision: 0.5, recall: 0.4, falsePositives: 200 });
  assert.equal(result.verdict, 'failed');
  assert.deepEqual(failedRules(result).sort(), ['false_positives', 'precision', 'recall']);
});

/* -- budgets -------------------------------------------------------------- */

test('an unmeasured latency is not within budget', () => {
  // A model whose speed nobody checked cannot be certified as fast enough.
  const unmeasured = gate({}, {}, { latencyBudgetMs: 50 });
  assert.equal(unmeasured.verdict, 'failed');
  assert.ok(failedRules(unmeasured).includes('latency'));

  assert.equal(gate({ latencyMs: 30 }, {}, { latencyBudgetMs: 50 }).verdict, 'passed');
  assert.equal(gate({ latencyMs: 80 }, {}, { latencyBudgetMs: 50 }).verdict, 'failed');
});

test('a model-size budget behaves the same way', () => {
  assert.equal(gate({}, {}, { modelSizeBudgetBytes: 1_000 }).verdict, 'failed');
  assert.equal(gate({ modelBytes: 500 }, {}, { modelSizeBudgetBytes: 1_000 }).verdict, 'passed');
  assert.equal(gate({ modelBytes: 5_000 }, {}, { modelSizeBudgetBytes: 1_000 }).verdict, 'failed');
});

test('budgets are off unless configured, so a gate never invents a limit', () => {
  assert.equal(DEFAULT_GATE_CONFIG.latencyBudgetMs, null);
  assert.equal(DEFAULT_GATE_CONFIG.modelSizeBudgetBytes, null);
  assert.equal(gate({}).checks.some((check) => check.rule === 'latency'), false);
});

/* -- per-camera regressions ----------------------------------------------- */

const withCameras = (production: MetricSet['byCamera'], candidateCameras: MetricSet['byCamera']) =>
  evaluatePromotionGate({
    production: { ...PRODUCTION, byCamera: production },
    candidate: { ...PRODUCTION, byCamera: candidateCameras },
    testSampleCount: 500,
    containsRealCctv: false,
  });

test('a better global average does not hide a per-camera collapse', () => {
  // This is the whole reason per-camera metrics exist: +3 on one camera and -15
  // on another averages out to an improvement and is a worse model to deploy.
  const result = withCameras(
    { 'CAM-01': { precision: 0.8, recall: 0.7, f1: 0.75 }, 'CAM-02': { precision: 0.8, recall: 0.7, f1: 0.75 } },
    { 'CAM-01': { precision: 0.85, recall: 0.75, f1: 0.80 }, 'CAM-02': { precision: 0.6, recall: 0.5, f1: 0.55 } },
  );
  assert.equal(result.verdict, 'failed');
  assert.ok(failedRules(result).includes('camera:CAM-02'));
  assert.ok(!failedRules(result).includes('camera:CAM-01'), 'the camera that improved must not be flagged');
});

test('a camera the candidate has no metrics for is a failure, not an omission', () => {
  const result = withCameras(
    { 'CAM-01': { precision: 0.8, recall: 0.7, f1: 0.75 }, 'CAM-02': { precision: 0.8, recall: 0.7, f1: 0.75 } },
    { 'CAM-01': { precision: 0.8, recall: 0.7, f1: 0.75 } },
  );
  assert.equal(result.verdict, 'failed');
  assert.ok(failedRules(result).includes('camera:CAM-02'));
});

test('uniform per-camera improvement passes', () => {
  const result = withCameras(
    { 'CAM-01': { precision: 0.8, recall: 0.7, f1: 0.75 }, 'CAM-02': { precision: 0.8, recall: 0.7, f1: 0.75 } },
    { 'CAM-01': { precision: 0.85, recall: 0.75, f1: 0.80 }, 'CAM-02': { precision: 0.82, recall: 0.74, f1: 0.78 } },
  );
  assert.equal(result.verdict, 'passed');
});

/* -- the domain caveat ---------------------------------------------------- */

test('a pass on non-CCTV data says so in its own reason', () => {
  // A gate result read out of context is how a stock-photo benchmark becomes a
  // CCTV accuracy claim.
  const result = gate({});
  assert.equal(result.verdict, 'passed');
  assert.match(result.reason, /KHÔNG phải cảnh quay CCTV thật/);
  assert.match(describeGateResult(result), /^ĐẠT/);
});

test('a pass on real camera footage says that instead', () => {
  const result = gate({}, { containsRealCctv: true });
  assert.match(result.reason, /camera thật/);
  assert.ok(!/KHÔNG phải/.test(result.reason));
});

test('the verdict summary never reads as a bare "better"', () => {
  assert.match(describeGateResult(gate({ recall: 0.1 })), /^KHÔNG ĐẠT/);
  assert.match(describeGateResult(evaluatePromotionGate({
    production: PRODUCTION, candidate: null, testSampleCount: 500, containsRealCctv: false,
  })), /^CHƯA ĐÁNH GIÁ/);
});
