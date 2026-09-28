import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runPoseShadow,
  summarizePoseShadow,
  validatePoseCandidate,
  type PoseCandidate,
  type PoseShadowEnvironment,
} from './pose-shadow.ts';

const candidate = (overrides: Partial<PoseCandidate> = {}): PoseCandidate => ({
  name: 'movenet-singlepose-lightning',
  version: '4',
  license: 'Apache-2.0',
  source: 'https://example.invalid/movenet.onnx',
  sha256: 'a'.repeat(64),
  inputShape: [1, 192, 192, 3],
  outputKeypoints: ['nose', 'left_shoulder', 'right_shoulder', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip'],
  budgetMs: 12,
  timeoutMs: 60,
  ...overrides,
});

function environment(times: readonly number[]): PoseShadowEnvironment {
  let index = 0;
  return {
    now: () => times[Math.min(index++, times.length - 1)],
    withTimeout: async (work) => work,
  };
}

const people = [
  { trackId: 1, posture: 'sitting' as const },
  { trackId: 2, posture: 'unknown' as const },
];

test('ứng viên thiếu license, hash hoặc ngân sách bị từ chối', () => {
  assert.deepEqual(validatePoseCandidate(candidate()), []);
  assert.deepEqual(
    validatePoseCandidate(candidate({ license: '' })).map((item) => item.field),
    ['license'],
  );
  assert.deepEqual(
    validatePoseCandidate(candidate({ sha256: 'abc' })).map((item) => item.field),
    ['sha256'],
  );
  assert.deepEqual(
    validatePoseCandidate(candidate({ budgetMs: 0 })).map((item) => item.field),
    ['budgetMs'],
  );
  assert.deepEqual(
    validatePoseCandidate(candidate({ timeoutMs: 5 })).map((item) => item.field),
    ['timeoutMs'],
  );
  assert.deepEqual(
    validatePoseCandidate(candidate({ outputKeypoints: [] })).map((item) => item.field),
    ['outputKeypoints'],
  );
});

test('không có ứng viên thì báo unavailable, không báo lỗi', async () => {
  const result = await runPoseShadow(environment([0, 0]), null, null, {}, people);
  assert.equal(result.outcome, 'unavailable');
  assert.match(result.reason, /docs\/pose-shadow-mode\.md/);
  assert.equal(result.affectedProduction, false);
});

test('so sánh với production nhưng không bao giờ ảnh hưởng production', async () => {
  const runner = async () => ([
    { trackId: 1, keypoints: [], posture: 'standing' as const },
    { trackId: 2, keypoints: [], posture: 'sitting' as const },
  ]);
  const result = await runPoseShadow(environment([100, 108]), candidate(), runner, {}, people);
  assert.equal(result.outcome, 'ok');
  assert.equal(result.affectedProduction, false);
  assert.deepEqual(result.comparisons.map((item) => item.agreement), [false, false]);
  // The specific improvement being tested: a posture production could not resolve.
  assert.deepEqual(result.comparisons.map((item) => item.resolvedUnknown), [false, true]);
});

test('vượt ngân sách vẫn đo được nhưng bị đánh dấu không đủ điều kiện deploy', async () => {
  const runner = async () => ([{ trackId: 1, keypoints: [], posture: 'sitting' as const }]);
  const result = await runPoseShadow(environment([100, 180]), candidate({ budgetMs: 12 }), runner, {}, people);
  assert.equal(result.outcome, 'over_budget');
  assert.equal(result.durationMs, 80);
  assert.match(result.reason, /không đủ điều kiện deploy/);
  assert.equal(result.comparisons.length, 2, 'vẫn so sánh được để biết có chính xác hơn không');
});

test('timeout yêu cầu runner huỷ công việc và bỏ kết quả', async () => {
  const env: PoseShadowEnvironment = {
    now: (() => { let index = 0; const times = [0, 60]; return () => times[Math.min(index++, 1)]; })(),
    withTimeout: async () => null,
  };
  let aborted = false;
  const result = await runPoseShadow(env, candidate(), async (_frame, _people, signal) => {
    signal.addEventListener('abort', () => { aborted = true; });
    return [];
  }, {}, people);
  assert.equal(result.outcome, 'timeout');
  assert.equal(aborted, true);
  assert.deepEqual(result.comparisons, []);
  assert.equal(result.affectedProduction, false);
});

test('ứng viên lỗi không làm vỡ vòng lặp', async () => {
  const runner = async () => { throw new Error('ORT session đã bị giải phóng'); };
  const result = await runPoseShadow(environment([0, 5]), candidate(), runner, {}, people);
  assert.equal(result.outcome, 'error');
  assert.match(result.reason, /ORT session/);
});

test('ứng viên khai báo sai thì không được chạy', async () => {
  let called = false;
  const runner = async () => { called = true; return []; };
  const result = await runPoseShadow(environment([0, 1]), candidate({ license: '' }), runner, {}, people);
  assert.equal(result.outcome, 'error');
  assert.equal(called, false, 'phải từ chối trước khi tải/chạy model');
});

test('tổng hợp báo null khi chưa có so sánh nào, không báo 0%', () => {
  const empty = summarizePoseShadow([]);
  assert.equal(empty.agreementRate, null);
  assert.equal(empty.comparisons, 0);

  const totals = summarizePoseShadow([
    {
      outcome: 'ok', reason: '', durationMs: 8, affectedProduction: false,
      comparisons: [
        { trackId: 1, productionPosture: 'sitting', candidatePosture: 'sitting', agreement: true, resolvedUnknown: false },
        { trackId: 2, productionPosture: 'unknown', candidatePosture: 'standing', agreement: false, resolvedUnknown: true },
      ],
    },
    { outcome: 'over_budget', reason: '', durationMs: 40, affectedProduction: false, comparisons: [] },
    { outcome: 'timeout', reason: '', durationMs: 60, affectedProduction: false, comparisons: [] },
  ]);
  assert.equal(totals.frames, 3);
  assert.equal(totals.comparisons, 2);
  assert.equal(totals.agreementRate, 0.5);
  assert.equal(totals.resolvedUnknowns, 1);
  assert.equal(totals.overBudgetFrames, 1);
  assert.equal(totals.timeouts, 1);
  assert.equal(totals.maxDurationMs, 60);
});
