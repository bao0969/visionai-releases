/**
 * What the detection loop is allowed to cost, and whether it is costing more.
 *
 * The dashboard already timed every stage, but it reported the *last* cycle,
 * sampled about once a second. That answers "how is it doing right now" and
 * nothing else: a two-second stall between samples is invisible, and the
 * end-to-end FPS it sits next to is computed from a single gap, so one outlier
 * moves it as much as a real slowdown does.
 *
 * What an operator actually notices is the slow cycles, not the typical one. So
 * this keeps a window of recent cycles and reports percentiles. An average hides
 * exactly the thing worth seeing: thirty fast cycles and one two-second freeze
 * average out to comfortable, and the freeze is the whole story.
 *
 * A budget makes "the detector is keeping up" a claim that can be checked rather
 * than an impression, and gives a regression something to fail against.
 */

export const PERF_STAGES = ['cycle', 'capture', 'quality', 'inference', 'decode', 'decide', 'draw'] as const;

export type PerfStage = (typeof PERF_STAGES)[number];

/** Milliseconds spent in each stage of one pass of the loop. `cycle` is the
 * end-to-end time, not the sum: waiting for a frame is part of it. */
export type CycleSample = Readonly<Record<PerfStage, number>>;

/** p95 ceiling per stage, in milliseconds. A stage with no ceiling is measured
 * and reported but cannot fail. */
export type PerfBudget = Readonly<Partial<Record<PerfStage, number>>>;

export type StageStats = Readonly<{ p50: number; p95: number; max: number }>;

export type BudgetBreach = Readonly<{ stage: PerfStage; p95: number; ceiling: number }>;

export type BudgetVerdict = Readonly<{
  /** `measuring` until the window holds enough cycles for a p95 to mean
   * anything. Reporting a verdict before then would be arithmetic, not
   * evidence. */
  status: 'measuring' | 'within' | 'over';
  samples: number;
  stages: Readonly<Record<PerfStage, StageStats>>;
  breaches: readonly BudgetBreach[];
}>;

/**
 * The loop targets ten cycles a second, so a cycle has 100ms. The stage ceilings
 * are what that leaves once inference has its share, set from the timings a
 * mid-range laptop produces on the CPU backend rather than from an aspiration:
 * a budget nothing can meet gets muted, and a muted budget catches nothing.
 * Inference was 140ms for YOLO26n; YOLO26s (2026-10-12) measured p95 158ms in
 * the dashboard on the office PC's WebGPU, so 140 would report a breach on
 * every healthy run. 200 still flags a run that has fallen to the CPU backend.
 */
export const DEFAULT_PERF_BUDGET: PerfBudget = Object.freeze({
  cycle: 220,
  inference: 200,
  decode: 25,
  decide: 10,
  draw: 20,
});

/** Below this a p95 is just "the slowest of a handful", which says nothing about
 * how the loop behaves. */
export const MIN_BUDGET_SAMPLES = 30;

export type PerfWindow = {
  push(sample: CycleSample): void;
  samples(): number;
  /** Percentiles per stage over the window as it stands. */
  stats(): Record<PerfStage, StageStats>;
  evaluate(budget?: PerfBudget): BudgetVerdict;
  reset(): void;
};

/**
 * Nearest-rank percentile over a sorted copy.
 *
 * Deliberately not interpolated: with a window this small an interpolated p95
 * invents a value between two measurements, and every number here should be a
 * duration something actually took. Note the consequence — under twenty samples
 * the p95 *is* the maximum, which is why the verdict stays `measuring` until the
 * window is fuller.
 */
function percentile(sorted: readonly number[], fraction: number) {
  if (!sorted.length) return 0;
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

const EMPTY_STATS: StageStats = Object.freeze({ p50: 0, p95: 0, max: 0 });

export function createPerfWindow(capacity = 120): PerfWindow {
  const size = Math.max(1, capacity);
  // A ring, not a growing array: this runs for a whole shift, and a window that
  // grew would be both a leak and a memory of a machine state long gone.
  const ring: CycleSample[] = [];
  let next = 0;

  const collect = (stage: PerfStage) => {
    const values = ring.map((sample) => sample[stage]).sort((left, right) => left - right);
    return values;
  };

  const stats = (): Record<PerfStage, StageStats> => {
    const result = {} as Record<PerfStage, StageStats>;
    for (const stage of PERF_STAGES) {
      const values = collect(stage);
      result[stage] = values.length
        ? { p50: percentile(values, 0.5), p95: percentile(values, 0.95), max: values[values.length - 1] }
        : EMPTY_STATS;
    }
    return result;
  };

  return {
    push(sample) {
      if (ring.length < size) ring.push(sample);
      else ring[next] = sample;
      next = (next + 1) % size;
    },
    samples: () => ring.length,
    stats,
    evaluate(budget = DEFAULT_PERF_BUDGET) {
      const measured = stats();
      const breaches: BudgetBreach[] = [];
      for (const stage of PERF_STAGES) {
        const ceiling = budget[stage];
        if (ceiling === undefined) continue;
        if (measured[stage].p95 > ceiling) {
          breaches.push({ stage, p95: measured[stage].p95, ceiling });
        }
      }
      if (ring.length < MIN_BUDGET_SAMPLES) {
        return { status: 'measuring', samples: ring.length, stages: measured, breaches: [] };
      }
      return {
        status: breaches.length ? 'over' : 'within',
        samples: ring.length,
        stages: measured,
        breaches,
      };
    },
    reset() {
      ring.length = 0;
      next = 0;
    },
  };
}

const STAGE_LABEL: Record<PerfStage, string> = {
  cycle: 'chu kỳ',
  capture: 'lấy khung',
  quality: 'chất lượng',
  inference: 'suy luận',
  decode: 'decode',
  decide: 'quyết định',
  draw: 'vẽ',
};

/**
 * One line for the operator.
 *
 * It names the stage that is over budget, because "chậm" is not something anyone
 * can act on and "suy luận p95 320ms, ngân sách 140ms" is. Percentiles are
 * labelled as such so nobody reads them as the typical cost.
 */
export function describeBudget(verdict: BudgetVerdict): string {
  if (verdict.status === 'measuring') {
    return `Đang đo (${verdict.samples}/${MIN_BUDGET_SAMPLES} chu kỳ)`;
  }
  const ms = (value: number) => `${Math.round(value)}ms`;
  const summary = `chu kỳ p50 ${ms(verdict.stages.cycle.p50)} · p95 ${ms(verdict.stages.cycle.p95)}`
    + ` · suy luận p95 ${ms(verdict.stages.inference.p95)}`;
  if (verdict.status === 'within') return `Đạt ngân sách · ${summary}`;
  const worst = verdict.breaches
    .map((breach) => `${STAGE_LABEL[breach.stage]} p95 ${ms(breach.p95)} > ${ms(breach.ceiling)}`)
    .join(' · ');
  return `Vượt ngân sách: ${worst} · ${summary}`;
}
