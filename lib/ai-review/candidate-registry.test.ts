import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceCandidate,
  advanceJob,
  approveCandidate,
  canTransitionCandidate,
  canTransitionJob,
  candidateIdFor,
  createTrainingJob,
  isProductionAssetPath,
  promoteCandidate,
  registerCandidate,
  rejectCandidate,
  shouldStartTraining,
  validateTrainingJob,
  type ModelCandidate,
  type TrainingJobInput,
} from './candidate-registry.ts';

const SHA = 'a'.repeat(64);

function jobInput(overrides: Partial<TrainingJobInput> = {}): TrainingJobInput {
  return {
    id: 'job-1',
    modelKey: 'knife',
    modelFamily: 'yolo',
    datasetVersion: 'dataset-v0007',
    datasetContentHash: SHA,
    hyperparameters: {
      seed: 42, epochs: 50, batchSize: 16, imageSize: 640,
      learningRate: 0.001, optimizer: 'adamw', baseWeights: 'knife-v1',
    },
    createdAt: '2026-09-18T12:00:00.000Z',
    hardware: 'cpu',
    sourceCommit: 'cddd3dc',
    environment: { python: '3.12.0' },
    ...overrides,
  };
}

function candidate(overrides: Partial<ModelCandidate> = {}): ModelCandidate {
  const base = registerCandidate({
    candidateId: 'knife-candidate-001-abcd1234',
    modelKey: 'knife',
    productionVersion: 'knife-v1',
    datasetVersion: 'dataset-v0007',
    trainingJobId: 'job-1',
    createdAt: '2026-09-18T12:00:00.000Z',
    artifact: { path: 'artifacts/candidates/knife-v2.onnx', sha256: SHA, bytes: 12_204_797 },
  });
  return { ...base, ...overrides };
}

/* -- the wall between candidates and production --------------------------- */

test('a candidate artifact may not live in the production model directory', () => {
  // public/models/ is what the browser loads and what CI hashes. A candidate
  // written there ships to cameras on the next deploy with nobody deciding to
  // promote it.
  for (const path of [
    'public/models/knife/model.onnx',
    'public\\models\\knife\\model.onnx',
    './public/models/coco/model.onnx',
    'public/models',
  ]) {
    assert.equal(isProductionAssetPath(path), true, `${path} was allowed`);
    assert.throws(
      () => registerCandidate({
        candidateId: 'c', modelKey: 'knife', productionVersion: 'knife-v1',
        datasetVersion: 'dataset-v0007', trainingJobId: 'job-1',
        createdAt: '2026-09-18T12:00:00.000Z',
        artifact: { path, sha256: SHA, bytes: 1 },
      }),
      TypeError,
      `${path} was registered`,
    );
  }
});

test('an ordinary artifact path is allowed', () => {
  assert.equal(isProductionAssetPath('artifacts/candidates/knife-v2.onnx'), false);
  assert.equal(isProductionAssetPath('runs/visionai/knife_v2/weights/best.onnx'), false);
  // ...and a path that merely mentions the words is not the production dir.
  assert.equal(isProductionAssetPath('artifacts/public-models-backup/x.onnx'), false);
});

test('a candidate is born trained, unmeasured and unapproved', () => {
  const fresh = candidate();
  assert.equal(fresh.status, 'trained');
  assert.equal(fresh.metrics, null, 'a candidate nobody has measured must say so');
  assert.equal(fresh.approvedBy, null);
  assert.equal(fresh.approvedAt, null);
});

test('a candidate cannot skip the benchmark on its way to shadow or approval', () => {
  assert.equal(canTransitionCandidate('trained', 'shadow'), false);
  assert.equal(canTransitionCandidate('trained', 'approved'), false);
  assert.equal(canTransitionCandidate('benchmark_failed', 'approved'), false);
  assert.equal(canTransitionCandidate('benchmark_passed', 'shadow'), true);
  assert.throws(() => advanceCandidate(candidate(), 'shadow'), TypeError);
});

test('a rejected candidate is terminal', () => {
  const rejected = rejectCandidate(candidate(), 'nhiều báo động giả');
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.notes, 'nhiều báo động giả');
  for (const to of ['trained', 'benchmark_passed', 'shadow', 'approved'] as const) {
    assert.equal(canTransitionCandidate('rejected', to), false, `rejected → ${to} was allowed`);
  }
});

test('approval requires a benchmark and a named approver, and promotes nothing', () => {
  assert.throws(() => approveCandidate(candidate(), 'operator', '2026-09-18T13:00:00.000Z'), TypeError);

  const benchmarked = advanceCandidate(candidate(), 'benchmark_passed', { metrics: { precision: 0.8 } });
  assert.throws(() => approveCandidate(benchmarked, '   ', '2026-09-18T13:00:00.000Z'), TypeError);

  const approved = approveCandidate(benchmarked, 'operator', '2026-09-18T13:00:00.000Z');
  assert.equal(approved.status, 'approved');
  assert.equal(approved.approvedBy, 'operator');
  // Approval changes a status and nothing else: the artifact stays exactly where
  // it was and the runtime still cannot reach it.
  assert.equal(approved.artifact.path, 'artifacts/candidates/knife-v2.onnx');
  assert.equal(isProductionAssetPath(approved.artifact.path), false);
});

test('promotion cannot happen through an ordinary state change', () => {
  const approved = approveCandidate(
    advanceCandidate(candidate(), 'benchmark_passed'),
    'operator',
    '2026-09-18T13:00:00.000Z',
  );
  // The state machine allows approved → promoted, but the generic mover refuses
  // it, so promotion cannot be reached by a caller that just walks statuses.
  assert.equal(canTransitionCandidate('approved', 'promoted'), true);
  assert.throws(() => advanceCandidate(approved, 'promoted'), TypeError);
});

test('promotion requires an approved candidate and an explicit human confirmation', () => {
  const benchmarked = advanceCandidate(candidate(), 'benchmark_passed');
  assert.throws(
    () => promoteCandidate(benchmarked, { approvedBy: 'operator', humanConfirmed: true, at: '2026-09-18T14:00:00.000Z' }),
    TypeError,
    'an unapproved candidate was promoted',
  );

  const approved = approveCandidate(benchmarked, 'operator', '2026-09-18T13:00:00.000Z');
  assert.throws(
    () => promoteCandidate(approved, { approvedBy: '', humanConfirmed: true, at: '2026-09-18T14:00:00.000Z' }),
    TypeError,
  );
  assert.throws(
    () => promoteCandidate(approved, { approvedBy: 'operator', humanConfirmed: false as never, at: '2026-09-18T14:00:00.000Z' }),
    TypeError,
  );

  const promoted = promoteCandidate(approved, { approvedBy: 'operator', humanConfirmed: true, at: '2026-09-18T14:00:00.000Z' });
  assert.equal(promoted.status, 'promoted');
  // Even a promoted record moves no bytes: the artifact path is unchanged and
  // still outside the production directory. Copying weights is a separate,
  // deliberate, human-run step.
  assert.equal(promoted.artifact.path, 'artifacts/candidates/knife-v2.onnx');
});

test('candidate ids are derived, so two runners name one artifact once', () => {
  assert.equal(candidateIdFor('knife', 'job-1', 1), candidateIdFor('knife', 'job-1', 1));
  assert.notEqual(candidateIdFor('knife', 'job-1', 1), candidateIdFor('knife', 'job-2', 1));
  assert.match(candidateIdFor('knife', 'job-1', 7), /^knife-candidate-007-[0-9a-f]{8}$/);
});

/* -- training jobs and reproducibility ------------------------------------ */

test('a job that could not be reproduced is refused at creation', () => {
  assert.deepEqual(validateTrainingJob(jobInput()), []);
  // Without the dataset content hash the job cannot prove which rows it saw.
  assert.ok(validateTrainingJob(jobInput({ datasetContentHash: '' })).length);
  assert.ok(validateTrainingJob(jobInput({ sourceCommit: '' })).length);
  assert.ok(validateTrainingJob(jobInput({
    hyperparameters: { ...jobInput().hyperparameters, seed: 1.5 },
  })).length);
  assert.ok(validateTrainingJob(jobInput({
    hyperparameters: { ...jobInput().hyperparameters, epochs: 0 },
  })).length);
  assert.throws(() => createTrainingJob(jobInput({ datasetVersion: '' })), TypeError);
});

test('a job records what it would take to run it again', () => {
  const job = createTrainingJob(jobInput());
  assert.equal(job.status, 'queued');
  assert.equal(job.hyperparameters.seed, 42);
  assert.equal(job.hyperparameters.baseWeights, 'knife-v1');
  assert.equal(job.datasetContentHash, SHA);
  assert.equal(job.sourceCommit, 'cddd3dc');
  assert.deepEqual(job.environment, { python: '3.12.0' });
});

test('a terminal job stays terminal', () => {
  const job = createTrainingJob(jobInput());
  const running = advanceJob(job, 'running', '2026-09-18T12:01:00.000Z');
  const failed = advanceJob(running, 'failed', '2026-09-18T12:05:00.000Z', 'hết bộ nhớ GPU');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failureReason, 'hết bộ nhớ GPU');
  // A failed job that could be flipped to succeeded is an audit trail nobody
  // can rely on.
  assert.equal(canTransitionJob('failed', 'succeeded'), false);
  assert.throws(() => advanceJob(failed, 'succeeded', '2026-09-18T12:06:00.000Z'), TypeError);
  assert.throws(() => advanceJob(failed, 'running', '2026-09-18T12:06:00.000Z'), TypeError);
});

test('a job cannot succeed without having run', () => {
  assert.equal(canTransitionJob('queued', 'succeeded'), false);
  assert.throws(() => advanceJob(createTrainingJob(jobInput()), 'succeeded', '2026-09-18T12:05:00.000Z'), TypeError);
});

/* -- auto-training trigger ------------------------------------------------ */

test('training does not start on too few verified samples', () => {
  const decision = shouldStartTraining({ reviewedSamples: 10, newSamplesSinceLastDataset: 10, activeJobs: 0 });
  assert.equal(decision.start, false);
  assert.match(decision.reason, /mẫu đã được duyệt/);
});

test('training does not start without enough new samples since the last dataset', () => {
  const decision = shouldStartTraining({ reviewedSamples: 500, newSamplesSinceLastDataset: 3, activeJobs: 0 });
  assert.equal(decision.start, false);
  assert.match(decision.reason, /mẫu mới/);
});

test('training does not start while another job is running', () => {
  const decision = shouldStartTraining({ reviewedSamples: 500, newSamplesSinceLastDataset: 500, activeJobs: 1 });
  assert.equal(decision.start, false);
  assert.match(decision.reason, /đang chạy/);
});

test('training starts only when every condition holds', () => {
  const decision = shouldStartTraining({ reviewedSamples: 500, newSamplesSinceLastDataset: 200, activeJobs: 0 });
  assert.equal(decision.start, true);
});

test('the trigger thresholds are configurable rather than baked in', () => {
  const decision = shouldStartTraining(
    { reviewedSamples: 5, newSamplesSinceLastDataset: 5, activeJobs: 0 },
    { minimumReviewedSamples: 1, minimumNewSamplesSinceLastDataset: 1 },
  );
  assert.equal(decision.start, true);
});
