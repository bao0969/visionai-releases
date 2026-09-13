/**
 * Shadow-mode harness for a candidate pose/keypoint model.
 *
 * Posture today is a bbox aspect-ratio heuristic with a per-track majority vote.
 * It cannot tell a person leaning over a desk from a person standing side-on, and
 * "this phone is in that person's hand" is box geometry rather than an observed
 * hand. Keypoints would fix both — but a candidate model may not touch an alert
 * until it has been measured, so this runs it alongside production, compares, and
 * discards its opinion.
 *
 * What a candidate must declare before it can be loaded at all (see
 * `validatePoseCandidate`): identity and version, a licence that permits this use,
 * the artefact hash, the input/output contract, and a per-frame compute budget. A
 * pose model that silently costs 80ms a frame does not "improve accuracy"; it
 * halves the frame rate, and on the CPU path that starves the media buffer.
 *
 * There is no candidate artefact in this repository. `docs/pose-shadow-mode.md`
 * records what is needed and which models were considered; until one is added,
 * `runPoseShadow` has nothing to run and says so.
 */

export type PoseKeypoint = Readonly<{ name: string; x: number; y: number; score: number }>;

export type PosePrediction = Readonly<{
  trackId: number;
  keypoints: readonly PoseKeypoint[];
  /** The candidate's own posture opinion, if it produces one. */
  posture?: 'sitting' | 'standing' | 'unknown';
}>;

export type PoseCandidate = Readonly<{
  name: string;
  version: string;
  /** SPDX identifier or an explicit grant. A model whose licence does not permit
   * this use is not a candidate, however good it is. */
  license: string;
  /** Where the artefact came from, so the provenance is reviewable. */
  source: string;
  sha256: string;
  inputShape: readonly number[];
  /** Keypoint names the output is expected to carry, in order. */
  outputKeypoints: readonly string[];
  /** Compute this model may use per frame. Exceeding it is a failure, not a
   * slow frame to be absorbed. */
  budgetMs: number;
  /** Hard cutoff before the run is abandoned. */
  timeoutMs: number;
}>;

export type PoseCandidateProblem = Readonly<{ field: string; message: string }>;

export function validatePoseCandidate(candidate: PoseCandidate): PoseCandidateProblem[] {
  const problems: PoseCandidateProblem[] = [];
  const text = (field: keyof PoseCandidate) => {
    const value = candidate[field];
    if (typeof value !== 'string' || !value.trim()) {
      problems.push({ field, message: 'bắt buộc và không được để trống' });
    }
  };
  text('name');
  text('version');
  text('license');
  text('source');
  if (!/^[0-9a-f]{64}$/.test(candidate.sha256)) {
    problems.push({ field: 'sha256', message: 'phải là SHA-256 dạng hex 64 ký tự' });
  }
  if (!candidate.inputShape.length || candidate.inputShape.some((value) => !Number.isFinite(value))) {
    problems.push({ field: 'inputShape', message: 'phải khai báo hình dạng input' });
  }
  if (!candidate.outputKeypoints.length) {
    problems.push({ field: 'outputKeypoints', message: 'phải khai báo danh sách keypoint' });
  }
  if (!(candidate.budgetMs > 0)) {
    problems.push({ field: 'budgetMs', message: 'phải là ngân sách dương cho mỗi khung hình' });
  }
  if (!(candidate.timeoutMs >= candidate.budgetMs)) {
    problems.push({ field: 'timeoutMs', message: 'phải lớn hơn hoặc bằng budgetMs' });
  }
  return problems;
}

export type PoseShadowOutcome =
  /** Ran inside budget; the comparison is usable. */
  | 'ok'
  /** Ran but over budget. Usable for accuracy, disqualifying for deployment. */
  | 'over_budget'
  | 'timeout'
  | 'error'
  /** No candidate configured. */
  | 'unavailable';

export type PoseShadowComparison = Readonly<{
  trackId: number;
  productionPosture: 'sitting' | 'standing' | 'unknown';
  candidatePosture: 'sitting' | 'standing' | 'unknown';
  agreement: boolean;
  /** Whether the candidate resolved a posture production left unknown. Counted
   * separately because that is the specific improvement being tested. */
  resolvedUnknown: boolean;
}>;

export type PoseShadowResult = Readonly<{
  outcome: PoseShadowOutcome;
  reason: string;
  durationMs: number;
  /** Always false. Kept in the payload so a consumer cannot read a shadow result
   * as something that influenced an alert. */
  affectedProduction: false;
  comparisons: readonly PoseShadowComparison[];
}>;

export type PoseRunner = (frame: unknown, people: readonly { trackId: number }[]) => Promise<readonly PosePrediction[]>;

export type PoseShadowEnvironment = Readonly<{
  now(): number;
  /** Resolves to `null` at `timeoutMs`, so a hung runner costs one frame rather
   * than the session. */
  withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T | null>;
}>;

/** Run a candidate alongside production and report how they differ.
 *
 * Never throws and never returns anything production reads. A candidate that
 * errors, hangs or exceeds its budget is recorded as such; the live decision is
 * already made from production's own posture by the time this runs.
 */
export async function runPoseShadow(
  env: PoseShadowEnvironment,
  candidate: PoseCandidate | null,
  runner: PoseRunner | null,
  frame: unknown,
  people: readonly { trackId: number; posture: 'sitting' | 'standing' | 'unknown' }[],
): Promise<PoseShadowResult> {
  if (!candidate || !runner) {
    return {
      outcome: 'unavailable',
      reason: 'Chưa có model pose ứng viên trong repo; xem docs/pose-shadow-mode.md.',
      durationMs: 0,
      affectedProduction: false,
      comparisons: [],
    };
  }
  const problems = validatePoseCandidate(candidate);
  if (problems.length) {
    return {
      outcome: 'error',
      reason: `Ứng viên pose khai báo thiếu: ${problems.map((item) => `${item.field} ${item.message}`).join('; ')}`,
      durationMs: 0,
      affectedProduction: false,
      comparisons: [],
    };
  }

  const startedAt = env.now();
  let predictions: readonly PosePrediction[] | null = null;
  try {
    predictions = await env.withTimeout(runner(frame, people), candidate.timeoutMs);
  } catch (error) {
    return {
      outcome: 'error',
      reason: error instanceof Error ? error.message : 'Model pose ứng viên lỗi.',
      durationMs: env.now() - startedAt,
      affectedProduction: false,
      comparisons: [],
    };
  }
  const durationMs = env.now() - startedAt;
  if (predictions === null) {
    return {
      outcome: 'timeout',
      reason: `Model pose ứng viên không trả kết quả trong ${candidate.timeoutMs}ms.`,
      durationMs,
      affectedProduction: false,
      comparisons: [],
    };
  }

  const byTrack = new Map(predictions.map((prediction) => [prediction.trackId, prediction]));
  const comparisons = people.map((person) => {
    const candidatePosture = byTrack.get(person.trackId)?.posture ?? 'unknown';
    return {
      trackId: person.trackId,
      productionPosture: person.posture,
      candidatePosture,
      agreement: candidatePosture === person.posture,
      resolvedUnknown: person.posture === 'unknown' && candidatePosture !== 'unknown',
    };
  });

  const overBudget = durationMs > candidate.budgetMs;
  return {
    outcome: overBudget ? 'over_budget' : 'ok',
    reason: overBudget
      ? `Vượt ngân sách ${candidate.budgetMs}ms (thực tế ${durationMs.toFixed(0)}ms); không đủ điều kiện deploy dù có chính xác hơn.`
      : 'Chạy trong ngân sách.',
    durationMs,
    affectedProduction: false,
    comparisons,
  };
}

export type PoseShadowTotals = Readonly<{
  frames: number;
  comparisons: number;
  agreements: number;
  resolvedUnknowns: number;
  overBudgetFrames: number;
  timeouts: number;
  errors: number;
  /** Null until at least one comparison exists: an agreement rate with no
   * comparisons behind it is not zero, it is unmeasured. */
  agreementRate: number | null;
  maxDurationMs: number;
}>;

export function summarizePoseShadow(results: readonly PoseShadowResult[]): PoseShadowTotals {
  let comparisons = 0;
  let agreements = 0;
  let resolvedUnknowns = 0;
  let overBudgetFrames = 0;
  let timeouts = 0;
  let errors = 0;
  let maxDurationMs = 0;
  for (const result of results) {
    comparisons += result.comparisons.length;
    agreements += result.comparisons.filter((item) => item.agreement).length;
    resolvedUnknowns += result.comparisons.filter((item) => item.resolvedUnknown).length;
    if (result.outcome === 'over_budget') overBudgetFrames += 1;
    if (result.outcome === 'timeout') timeouts += 1;
    if (result.outcome === 'error') errors += 1;
    maxDurationMs = Math.max(maxDurationMs, result.durationMs);
  }
  return {
    frames: results.length,
    comparisons,
    agreements,
    resolvedUnknowns,
    overBudgetFrames,
    timeouts,
    errors,
    agreementRate: comparisons > 0 ? agreements / comparisons : null,
    maxDurationMs,
  };
}
