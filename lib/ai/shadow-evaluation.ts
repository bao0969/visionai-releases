/**
 * Running a candidate model beside production without letting it near an alert.
 *
 * Shadow mode is the last measurement before a human decides, and it is the one
 * that happens on real frames from the real cameras. That makes it the most
 * useful signal in the pipeline and the most dangerous thing to get wrong, so
 * the arrangement is deliberately lopsided:
 *
 *  - The candidate produces predictions. That is all it produces. There is no
 *    return path from this module into the decision engine, the alert history,
 *    Telegram, the PTZ controls or the thresholds. `ShadowObservation` is a
 *    record, not a command, and `assertNoAlertSideEffects` exists so a future
 *    edit that tries to make it one fails a test instead of shipping.
 *  - Production always wins the hardware. A candidate that cannot be scored
 *    inside the frame budget is skipped, and the skip is counted rather than
 *    waited out. A monitoring system that drops frames because it was busy
 *    evaluating a model that is not even deployed has its priorities exactly
 *    backwards.
 *
 * Built on `compareShadowPrediction` in ./shadow-mode.ts rather than replacing
 * it: that function already encodes "the shadow result does not change the
 * production result", and it is tested.
 */

import { compareShadowPrediction, type ModelPrediction } from './shadow-mode.ts';

/** What the two models said about one frame, and where they differ.
 *
 * `productionOnly` and `candidateOnly` are kept apart because they are different
 * failures with different costs: a class only production reports is a potential
 * new miss (the candidate would have stayed silent), and a class only the
 * candidate reports is a potential new false alarm. Collapsing them into
 * "disagreement" loses the distinction that decides whether a candidate is
 * safer or noisier. */
export type ShadowObservation = Readonly<{
  frameId: number;
  cameraId: string;
  capturedAt: string;
  productionModel: string;
  candidateModel: string;
  productionLabels: readonly string[];
  candidateLabels: readonly string[];
  agreement: boolean;
  productionOnly: readonly string[];
  candidateOnly: readonly string[];
  /** Present only where a human has already ruled on this frame. Never derived
   * from either model: two models agreeing is not evidence that either is
   * right. */
  groundTruth: readonly string[] | null;
  productionLatencyMs: number | null;
  candidateLatencyMs: number | null;
}>;

export type ShadowFrameInput = Readonly<{
  frameId: number;
  cameraId: string;
  capturedAt: string;
  production: readonly ModelPrediction[];
  candidate: readonly ModelPrediction[];
  groundTruth?: readonly string[];
  productionLatencyMs?: number;
  candidateLatencyMs?: number;
}>;

function labelsOf(predictions: readonly ModelPrediction[]): string[] {
  return [...new Set(predictions.map((prediction) => prediction.label))].sort();
}

function modelOf(predictions: readonly ModelPrediction[], fallback: string): string {
  return predictions[0]?.model ?? fallback;
}

/** Compare one frame. Pure, and produces a record with no methods and no
 * callbacks — there is nothing on the returned object that could be invoked to
 * cause an effect. */
export function observeShadowFrame(input: ShadowFrameInput): ShadowObservation {
  const productionLabels = labelsOf(input.production);
  const candidateLabels = labelsOf(input.candidate);
  const productionSet = new Set(productionLabels);
  const candidateSet = new Set(candidateLabels);

  // Delegated so "the shadow result does not change the production result" has
  // one implementation, already tested in ./shadow-mode.test.ts.
  const headline = compareShadowPrediction(
    input.production[0] ?? { model: modelOf(input.production, 'production'), label: '', confidence: 0 },
    input.candidate[0] ?? { model: modelOf(input.candidate, 'candidate'), label: '', confidence: 0 },
  );

  return {
    frameId: input.frameId,
    cameraId: input.cameraId,
    capturedAt: input.capturedAt,
    productionModel: modelOf(input.production, 'production'),
    candidateModel: modelOf(input.candidate, 'candidate'),
    productionLabels,
    candidateLabels,
    agreement: productionLabels.length === candidateLabels.length
      && productionLabels.every((label) => candidateSet.has(label))
      && headline.shadowOnly,
    productionOnly: productionLabels.filter((label) => !candidateSet.has(label)),
    candidateOnly: candidateLabels.filter((label) => !productionSet.has(label)),
    groundTruth: input.groundTruth ? [...input.groundTruth].sort() : null,
    productionLatencyMs: input.productionLatencyMs ?? null,
    candidateLatencyMs: input.candidateLatencyMs ?? null,
  };
}

/* ------------------------------------------------------------- scheduling -- */

export type ShadowBudget = Readonly<{
  /** Score one frame in this many. 5 means one frame in five. */
  sampleEveryNthFrame: number;
  /** Production inference time above which shadow stands down entirely. The
   * cameras are the product; the candidate is an experiment. */
  productionLatencyCeilingMs: number;
  /** Candidate inference time above which its sampling rate is halved. */
  candidateLatencyCeilingMs: number;
  /** Sampling never becomes rarer than this, so a permanently slow candidate
   * degrades to "almost never" rather than to a silent nothing that looks like
   * a bug. */
  maxSampleInterval: number;
}>;

export const DEFAULT_SHADOW_BUDGET: ShadowBudget = Object.freeze({
  sampleEveryNthFrame: 10,
  productionLatencyCeilingMs: 120,
  candidateLatencyCeilingMs: 80,
  maxSampleInterval: 120,
});

export type ShadowSchedulerState = Readonly<{
  /** Current interval, which backs off under load and recovers when it clears. */
  interval: number;
  framesSinceLastRun: number;
  scored: number;
  skippedForBudget: number;
  /** Set when shadow has stood down entirely, with the reason, so a UI can say
   * "paused because production is slow" instead of showing nothing. */
  standDownReason: string | null;
}>;

export function createShadowSchedulerState(budget: ShadowBudget = DEFAULT_SHADOW_BUDGET): ShadowSchedulerState {
  return {
    interval: Math.max(1, budget.sampleEveryNthFrame),
    framesSinceLastRun: 0,
    scored: 0,
    skippedForBudget: 0,
    standDownReason: null,
  };
}

export type ShadowDecision = Readonly<{ run: boolean; reason: string }>;

/**
 * Decide whether to score this frame with the candidate.
 *
 * Checked before the candidate runs, never after: the point is to avoid
 * spending the time, and a check that happens once the work is done has saved
 * nothing. Production's own latency is the first input, because the only
 * question that matters is whether production has headroom to spare.
 */
export function shouldRunShadow(
  state: ShadowSchedulerState,
  frame: Readonly<{ productionLatencyMs: number; lastCandidateLatencyMs: number | null }>,
  budget: Partial<ShadowBudget> = {},
): { state: ShadowSchedulerState; decision: ShadowDecision } {
  const settings = { ...DEFAULT_SHADOW_BUDGET, ...budget };

  if (frame.productionLatencyMs > settings.productionLatencyCeilingMs) {
    // Production is struggling. Nothing about an unpromoted candidate is worth
    // one dropped frame of monitoring.
    return {
      state: {
        ...state,
        framesSinceLastRun: state.framesSinceLastRun + 1,
        skippedForBudget: state.skippedForBudget + 1,
        standDownReason: `production đang chậm (${Math.round(frame.productionLatencyMs)}ms)`,
      },
      decision: { run: false, reason: 'nhường tài nguyên cho luồng production' },
    };
  }

  // A candidate that was slow last time samples half as often, bounded so it
  // degrades to "almost never" rather than to a silent nothing.
  const interval = frame.lastCandidateLatencyMs !== null
    && frame.lastCandidateLatencyMs > settings.candidateLatencyCeilingMs
    ? Math.min(settings.maxSampleInterval, Math.max(1, state.interval) * 2)
    : Math.max(1, settings.sampleEveryNthFrame);

  const framesSinceLastRun = state.framesSinceLastRun + 1;
  if (framesSinceLastRun < interval) {
    return {
      state: { ...state, interval, framesSinceLastRun, standDownReason: null },
      decision: { run: false, reason: `chờ đủ ${interval} khung hình giữa hai lần chạy` },
    };
  }
  return {
    state: { ...state, interval, framesSinceLastRun: 0, scored: state.scored + 1, standDownReason: null },
    decision: { run: true, reason: 'trong ngân sách' },
  };
}

/* --------------------------------------------------------------- summary -- */

export type ShadowSummary = Readonly<{
  frames: number;
  agreements: number;
  agreementRate: number;
  /** Labels the candidate would have stopped reporting — potential new misses. */
  productionOnly: Readonly<Record<string, number>>;
  /** Labels the candidate adds — potential new false alarms. */
  candidateOnly: Readonly<Record<string, number>>;
  byCamera: Readonly<Record<string, Readonly<{ frames: number; agreements: number }>>>;
  /** Only over frames a human has actually ruled on. Null when there are none,
   * rather than a rate computed over zero. */
  groundTruthFrames: number;
  productionCorrect: number | null;
  candidateCorrect: number | null;
  meanCandidateLatencyMs: number | null;
}>;

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((item) => set.has(item));
}

/**
 * Roll up a shadow run.
 *
 * Accuracy is reported only over frames with human ground truth, and is null
 * when there are none. A "candidate agrees with production 94% of the time"
 * number is a similarity measurement, not an accuracy one, and the two are
 * reported as separate fields so they cannot be read as each other.
 */
export function summarizeShadowRun(observations: readonly ShadowObservation[]): ShadowSummary {
  const productionOnly: Record<string, number> = {};
  const candidateOnly: Record<string, number> = {};
  const byCamera: Record<string, { frames: number; agreements: number }> = {};
  let agreements = 0;
  let groundTruthFrames = 0;
  let productionCorrect = 0;
  let candidateCorrect = 0;
  let latencyTotal = 0;
  let latencySamples = 0;

  for (const observation of observations) {
    if (observation.agreement) agreements += 1;
    for (const label of observation.productionOnly) productionOnly[label] = (productionOnly[label] ?? 0) + 1;
    for (const label of observation.candidateOnly) candidateOnly[label] = (candidateOnly[label] ?? 0) + 1;

    const camera = byCamera[observation.cameraId] ?? { frames: 0, agreements: 0 };
    camera.frames += 1;
    if (observation.agreement) camera.agreements += 1;
    byCamera[observation.cameraId] = camera;

    if (observation.groundTruth) {
      groundTruthFrames += 1;
      if (sameSet(observation.productionLabels, observation.groundTruth)) productionCorrect += 1;
      if (sameSet(observation.candidateLabels, observation.groundTruth)) candidateCorrect += 1;
    }
    if (observation.candidateLatencyMs !== null) {
      latencyTotal += observation.candidateLatencyMs;
      latencySamples += 1;
    }
  }

  return {
    frames: observations.length,
    agreements,
    agreementRate: observations.length ? agreements / observations.length : 0,
    productionOnly,
    candidateOnly,
    byCamera,
    groundTruthFrames,
    productionCorrect: groundTruthFrames ? productionCorrect : null,
    candidateCorrect: groundTruthFrames ? candidateCorrect : null,
    meanCandidateLatencyMs: latencySamples ? latencyTotal / latencySamples : null,
  };
}

/**
 * The property every shadow record must have.
 *
 * Exported so it can be asserted in tests rather than merely intended. A shadow
 * observation carries data and nothing callable: no function, no promise, no
 * handle that could reach the alert path. If someone later adds a
 * `dispatch()` or an `onAlert` to make shadow "useful", this stops them.
 */
export function assertNoAlertSideEffects(observation: ShadowObservation): void {
  for (const [key, value] of Object.entries(observation)) {
    if (typeof value === 'function') {
      throw new TypeError(`Bản ghi shadow không được chứa hàm có thể gọi: "${key}".`);
    }
    if (value && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function') {
      throw new TypeError(`Bản ghi shadow không được chứa promise: "${key}".`);
    }
  }
}
