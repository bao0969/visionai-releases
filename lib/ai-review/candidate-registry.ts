/**
 * Training runs, the models they produce, and the wall between those models and
 * production.
 *
 * The wall is the point of this file. Everything else here is bookkeeping that
 * could be done a dozen ways; the part that must not be got wrong is that a
 * model produced by this pipeline cannot become the model the cameras run,
 * however many steps succeed and however good the numbers look. Promotion is a
 * human action taken elsewhere. This module can carry a candidate as far as
 * `approved` and no further, and `PRODUCTION_ASSET_ROOTS` exists so that
 * "approved" cannot quietly mean "written over the production weights".
 *
 * Reproducibility is the other half. A candidate whose training cannot be
 * repeated is a candidate whose metrics cannot be trusted, so a job records its
 * seed, its hyperparameters, the dataset version by name *and* content hash, and
 * the commit of the code that ran it. A job missing any of those is rejected at
 * creation rather than discovered to be unreproducible months later.
 */

import { createHash } from 'node:crypto';

/* ------------------------------------------------------------------ jobs -- */

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = typeof JOB_STATUSES[number];

/** Which transitions are legal. A terminal state is terminal: a `failed` job
 * that could be flipped to `succeeded` is an audit trail nobody can rely on. */
const JOB_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = Object.freeze({
  queued: ['running', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
});

export function canTransitionJob(from: JobStatus, to: JobStatus): boolean {
  return (JOB_TRANSITIONS[from] ?? []).includes(to);
}

/** Everything needed to run the same training again and get the same weights.
 * Anything absent here is a reason the run cannot be reproduced. */
export type TrainingHyperparameters = Readonly<{
  seed: number;
  epochs: number;
  batchSize: number;
  imageSize: number;
  learningRate: number;
  optimizer: string;
  /** What this was fine-tuned from. `null` means trained from scratch, which is
   * a claim, not a default — an unrecorded base model makes a candidate's
   * lineage unknowable. */
  baseWeights: string | null;
}>;

export type TrainingJob = Readonly<{
  id: string;
  modelKey: string;
  modelFamily: string;
  datasetVersion: string;
  /** The dataset's content hash at the time the job started. If the version were
   * ever rebuilt, this is what proves the job trained on different rows than a
   * later reader would find under the same name. */
  datasetContentHash: string;
  hyperparameters: TrainingHyperparameters;
  status: JobStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Free-form, recorded rather than interpreted: "cuda:0 / RTX 4090", "cpu". */
  hardware: string;
  sourceCommit: string;
  /** Package versions where the runner can report them. Absent is honest;
   * invented is not. */
  environment: Readonly<Record<string, string>>;
  /** Present only on a failed job, and never a stack trace or a path — a job
   * record can reach a UI. */
  failureReason: string | null;
}>;

export type TrainingJobInput = Omit<TrainingJob, 'status' | 'startedAt' | 'finishedAt' | 'failureReason'>;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function validateTrainingJob(input: TrainingJobInput): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, message: string) => { if (!ok) errors.push(message); };
  need(nonEmpty(input.id), 'id must not be empty');
  need(nonEmpty(input.modelKey), 'modelKey must not be empty');
  need(nonEmpty(input.datasetVersion), 'datasetVersion must not be empty');
  // Without this the job cannot prove which rows it trained on.
  need(nonEmpty(input.datasetContentHash), 'datasetContentHash must not be empty');
  need(nonEmpty(input.sourceCommit), 'sourceCommit must not be empty');
  const hyper = input.hyperparameters;
  need(Number.isSafeInteger(hyper.seed), 'seed must be an integer');
  need(positive(hyper.epochs), 'epochs must be positive');
  need(positive(hyper.batchSize), 'batchSize must be positive');
  need(positive(hyper.imageSize), 'imageSize must be positive');
  need(positive(hyper.learningRate), 'learningRate must be positive');
  need(nonEmpty(hyper.optimizer), 'optimizer must not be empty');
  return errors;
}

export function createTrainingJob(input: TrainingJobInput): TrainingJob {
  const errors = validateTrainingJob(input);
  if (errors.length) throw new TypeError(`Cấu hình huấn luyện không hợp lệ: ${errors.join('; ')}`);
  return { ...input, status: 'queued', startedAt: null, finishedAt: null, failureReason: null };
}

export function advanceJob(
  job: TrainingJob,
  to: JobStatus,
  at: string,
  failureReason?: string,
): TrainingJob {
  if (!canTransitionJob(job.status, to)) {
    throw new TypeError(`Không thể chuyển job từ "${job.status}" sang "${to}".`);
  }
  return {
    ...job,
    status: to,
    startedAt: to === 'running' ? at : job.startedAt,
    finishedAt: to === 'running' ? job.finishedAt : at,
    failureReason: to === 'failed' ? (failureReason ?? 'không rõ nguyên nhân') : job.failureReason,
  };
}

/**
 * Whether another training run may start.
 *
 * Auto-training is allowed in this phase; auto-promotion is not. The conditions
 * are conservative and every one of them is a real failure mode: training on a
 * handful of samples produces a model that is worse in ways the benchmark may
 * not catch, and two jobs at once on one machine produce two slow jobs and
 * unrepeatable timings.
 */
export type TrainTriggerConfig = Readonly<{
  minimumReviewedSamples: number;
  minimumNewSamplesSinceLastDataset: number;
  allowConcurrentJobs: boolean;
}>;

export const DEFAULT_TRAIN_TRIGGER: TrainTriggerConfig = Object.freeze({
  // Deliberately conservative, and deliberately not presented as a tuned
  // number: nothing here has measured how many verified samples are enough.
  minimumReviewedSamples: 200,
  minimumNewSamplesSinceLastDataset: 50,
  allowConcurrentJobs: false,
});

export type TriggerDecision = Readonly<{ start: boolean; reason: string }>;

export function shouldStartTraining(
  state: Readonly<{ reviewedSamples: number; newSamplesSinceLastDataset: number; activeJobs: number }>,
  config: Partial<TrainTriggerConfig> = {},
): TriggerDecision {
  const settings = { ...DEFAULT_TRAIN_TRIGGER, ...config };
  if (!settings.allowConcurrentJobs && state.activeJobs > 0) {
    return { start: false, reason: 'đã có job huấn luyện đang chạy' };
  }
  if (state.reviewedSamples < settings.minimumReviewedSamples) {
    return {
      start: false,
      reason: `mới có ${state.reviewedSamples}/${settings.minimumReviewedSamples} mẫu đã được duyệt`,
    };
  }
  if (state.newSamplesSinceLastDataset < settings.minimumNewSamplesSinceLastDataset) {
    return {
      start: false,
      reason: `chỉ có ${state.newSamplesSinceLastDataset}/${settings.minimumNewSamplesSinceLastDataset} mẫu mới kể từ bộ dữ liệu gần nhất`,
    };
  }
  return { start: true, reason: 'đủ điều kiện huấn luyện ứng viên mới' };
}

/* ------------------------------------------------------------- candidates -- */

export const CANDIDATE_STATUSES = [
  'trained',
  'benchmark_failed',
  'benchmark_passed',
  'shadow',
  'approved',
  'rejected',
  'promoted',
] as const;
export type CandidateStatus = typeof CANDIDATE_STATUSES[number];

/**
 * Legal candidate transitions.
 *
 * Two properties are load-bearing:
 *
 *  - Nothing reaches `shadow` or `approved` without `benchmark_passed` first. A
 *    candidate cannot be waved past measurement because someone is confident.
 *  - `promoted` is reachable only from `approved`, and this module never
 *    performs that transition itself — see `approveCandidate`, which stops at
 *    `approved`, and `promoteCandidate`, which requires an explicit human
 *    authorisation token and still does not touch any file.
 */
const CANDIDATE_TRANSITIONS: Readonly<Record<CandidateStatus, readonly CandidateStatus[]>> = Object.freeze({
  trained: ['benchmark_passed', 'benchmark_failed', 'rejected'],
  benchmark_failed: ['rejected', 'trained'],
  benchmark_passed: ['shadow', 'approved', 'rejected'],
  shadow: ['approved', 'rejected'],
  approved: ['promoted', 'rejected'],
  rejected: [],
  promoted: [],
});

export function canTransitionCandidate(from: CandidateStatus, to: CandidateStatus): boolean {
  return (CANDIDATE_TRANSITIONS[from] ?? []).includes(to);
}

export type CandidateArtifact = Readonly<{
  /** Where the weights live. Checked against `PRODUCTION_ASSET_ROOTS`. */
  path: string;
  sha256: string;
  bytes: number;
}>;

export type ModelCandidate = Readonly<{
  candidateId: string;
  modelKey: string;
  /** The production model this is a candidate to replace, recorded so a
   * benchmark always has something to compare against. */
  productionVersion: string;
  datasetVersion: string;
  trainingJobId: string;
  createdAt: string;
  status: CandidateStatus;
  artifact: CandidateArtifact;
  /** Filled by the benchmark step; null until then. A candidate with no metrics
   * is a candidate nobody has measured, and the gate says so. */
  metrics: unknown | null;
  /** Set when a human approves. Not a promotion. */
  approvedBy: string | null;
  approvedAt: string | null;
  notes: string | null;
}>;

/**
 * Paths a candidate artifact may never be written to.
 *
 * `public/models/` is what the browser loads and what
 * `scripts/check-model-manifest.ts` hashes in CI. A candidate written there
 * would be served to cameras on the next deploy without anyone deciding to
 * promote it — the exact failure this whole phase is built to prevent. Checked
 * rather than documented, because a comment does not stop a path being passed.
 */
export const PRODUCTION_ASSET_ROOTS: readonly string[] = Object.freeze(['public/models', 'public\\models']);

export function isProductionAssetPath(path: string): boolean {
  const normalized = path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  return PRODUCTION_ASSET_ROOTS.some((root) => {
    const rootPath = root.replace(/\\/g, '/');
    return normalized === rootPath || normalized.startsWith(`${rootPath}/`);
  });
}

export function validateCandidate(
  input: Omit<ModelCandidate, 'status' | 'metrics' | 'approvedBy' | 'approvedAt' | 'notes'>,
): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, message: string) => { if (!ok) errors.push(message); };
  need(nonEmpty(input.candidateId), 'candidateId must not be empty');
  need(nonEmpty(input.modelKey), 'modelKey must not be empty');
  need(nonEmpty(input.productionVersion), 'productionVersion must not be empty');
  need(nonEmpty(input.datasetVersion), 'datasetVersion must not be empty');
  need(nonEmpty(input.trainingJobId), 'trainingJobId must not be empty');
  need(/^[0-9a-f]{64}$/.test(input.artifact.sha256), 'artifact.sha256 must be a SHA-256 hex digest');
  need(positive(input.artifact.bytes), 'artifact.bytes must be positive');
  need(nonEmpty(input.artifact.path), 'artifact.path must not be empty');
  need(
    !isProductionAssetPath(input.artifact.path),
    'artifact.path must not be inside the production model directory',
  );
  return errors;
}

export function registerCandidate(
  input: Omit<ModelCandidate, 'status' | 'metrics' | 'approvedBy' | 'approvedAt' | 'notes'>,
): ModelCandidate {
  const errors = validateCandidate(input);
  if (errors.length) throw new TypeError(`Ứng viên mô hình không hợp lệ: ${errors.join('; ')}`);
  return { ...input, status: 'trained', metrics: null, approvedBy: null, approvedAt: null, notes: null };
}

export function advanceCandidate(
  candidate: ModelCandidate,
  to: CandidateStatus,
  patch: Partial<Pick<ModelCandidate, 'metrics' | 'notes'>> = {},
): ModelCandidate {
  if (!canTransitionCandidate(candidate.status, to)) {
    throw new TypeError(`Không thể chuyển ứng viên từ "${candidate.status}" sang "${to}".`);
  }
  if (to === 'promoted') {
    // Reachable only through `promoteCandidate`, which demands an explicit
    // human authorisation. Routing it through here would make promotion an
    // ordinary state change.
    throw new TypeError('Thăng cấp lên production phải đi qua promoteCandidate với phê duyệt của con người.');
  }
  return { ...candidate, status: to, ...patch };
}

/**
 * Whether a candidate is in a state a human may sign off on, and why not.
 *
 * Exists so the answer lives in one place rather than being re-derived by every
 * caller. A route that decided this for itself could approve a candidate whose
 * benchmark failed simply because the client posted the right action, and the
 * gate would have been advisory rather than binding.
 */
export function evaluateApprovalReadiness(
  candidate: ModelCandidate,
): { ready: true } | { ready: false; reason: string } {
  if (candidate.status === 'approved' || candidate.status === 'promoted') {
    return { ready: false, reason: 'Ứng viên này đã được phê duyệt.' };
  }
  if (candidate.status === 'rejected') {
    return { ready: false, reason: 'Ứng viên đã bị từ chối nên không thể phê duyệt.' };
  }
  if (candidate.status === 'trained') {
    return { ready: false, reason: 'Ứng viên chưa qua benchmark. Phải đo trước khi phê duyệt.' };
  }
  if (candidate.status === 'benchmark_failed') {
    return { ready: false, reason: 'Ứng viên không đạt benchmark nên không thể phê duyệt.' };
  }
  if (candidate.metrics === null) {
    // Reachable when a status was set without metrics attached. A candidate
    // nobody measured is not a candidate anybody can sign off on.
    return { ready: false, reason: 'Ứng viên chưa có chỉ số đo nên không đủ cơ sở phê duyệt.' };
  }
  return { ready: true };
}

/**
 * Record a human's approval.
 *
 * Approval changes a status and nothing else. It does not copy the artifact, it
 * does not touch the manifest, and it does not make the candidate reachable by
 * the runtime. Somebody deciding a model looks good and that model becoming the
 * model the cameras run are two separate events, and keeping them separate is
 * what makes the first one safe to do quickly.
 */
export function approveCandidate(
  candidate: ModelCandidate,
  approvedBy: string,
  approvedAt: string,
): ModelCandidate {
  if (!nonEmpty(approvedBy)) throw new TypeError('Phê duyệt phải ghi rõ người phê duyệt.');
  if (candidate.status !== 'benchmark_passed' && candidate.status !== 'shadow') {
    throw new TypeError(`Chỉ ứng viên đã qua benchmark mới được phê duyệt; trạng thái hiện tại "${candidate.status}".`);
  }
  return {
    ...candidate,
    status: 'approved',
    approvedBy: approvedBy.trim(),
    approvedAt: new Date(approvedAt).toISOString(),
  };
}

export function rejectCandidate(candidate: ModelCandidate, notes: string): ModelCandidate {
  if (!canTransitionCandidate(candidate.status, 'rejected')) {
    throw new TypeError(`Không thể từ chối ứng viên ở trạng thái "${candidate.status}".`);
  }
  return { ...candidate, status: 'rejected', notes: notes.trim() || null };
}

/**
 * Mark a candidate promoted. Not implemented as an action, on purpose.
 *
 * This function exists so the state machine is complete and so the *conditions*
 * for promotion are written down and tested. It records a decision; it copies
 * nothing, writes nothing and deploys nothing. Moving weights into
 * `public/models/` and updating the manifest is a separate, deliberate,
 * human-run step outside this pipeline — which is the whole reason the pipeline
 * is safe to run automatically.
 */
export function promoteCandidate(
  candidate: ModelCandidate,
  authorization: Readonly<{ approvedBy: string; humanConfirmed: true; at: string }>,
): ModelCandidate {
  if (candidate.status !== 'approved') {
    throw new TypeError(`Chỉ ứng viên đã được phê duyệt mới được thăng cấp; trạng thái hiện tại "${candidate.status}".`);
  }
  // Typed as the literal `true`, so there is no value a caller can pass by
  // accident and no default that could drift to permissive.
  if (authorization.humanConfirmed !== true || !nonEmpty(authorization.approvedBy)) {
    throw new TypeError('Thăng cấp lên production cần xác nhận rõ ràng của con người.');
  }
  return { ...candidate, status: 'promoted', notes: candidate.notes, approvedAt: new Date(authorization.at).toISOString() };
}

/** `knife-v2-candidate-001`. Derived, so two runners naming the same job produce
 * the same id rather than two rows for one artifact. */
export function candidateIdFor(modelKey: string, trainingJobId: string, sequence: number): string {
  const suffix = String(sequence).padStart(3, '0');
  return `${modelKey}-candidate-${suffix}-${createHash('sha256').update(trainingJobId).digest('hex').slice(0, 8)}`;
}
