import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoAlertSideEffects,
  createShadowSchedulerState,
  observeShadowFrame,
  shouldRunShadow,
  summarizeShadowRun,
  DEFAULT_SHADOW_BUDGET,
  type ShadowObservation,
} from './shadow-evaluation.ts';

const prediction = (model: string, label: string, confidence = 0.8) => ({ model, label, confidence });

function frame(overrides: Partial<Parameters<typeof observeShadowFrame>[0]> = {}) {
  return observeShadowFrame({
    frameId: 1,
    cameraId: 'CAM-01',
    capturedAt: '2026-09-18T08:00:00.000Z',
    production: [prediction('knife-v1', 'Dao')],
    candidate: [prediction('knife-v2', 'Dao')],
    ...overrides,
  });
}

/* -- a shadow record cannot cause anything -------------------------------- */

test('a shadow observation carries data and nothing callable', () => {
  // If someone later adds a dispatch() or an onAlert to make shadow "useful",
  // this is what stops them.
  assert.doesNotThrow(() => assertNoAlertSideEffects(frame()));
  const tampered = { ...frame(), dispatch: () => 'alert' } as unknown as ShadowObservation;
  assert.throws(() => assertNoAlertSideEffects(tampered), TypeError);
  const pending = { ...frame(), pending: Promise.resolve() } as unknown as ShadowObservation;
  assert.throws(() => assertNoAlertSideEffects(pending), TypeError);
});

test('the candidate never alters what production reported', () => {
  const observation = frame({
    production: [prediction('knife-v1', 'Dao', 0.6)],
    candidate: [prediction('knife-v2', 'Điện thoại', 0.99)],
  });
  // A much more confident candidate disagreeing changes nothing about the
  // production side of the record.
  assert.deepEqual([...observation.productionLabels], ['Dao']);
  assert.equal(observation.productionModel, 'knife-v1');
  assert.equal(observation.agreement, false);
});

/* -- the comparison ------------------------------------------------------- */

test('agreement is exact, not "close enough"', () => {
  assert.equal(frame().agreement, true);
  assert.equal(frame({ candidate: [prediction('knife-v2', 'Điện thoại')] }).agreement, false);
  assert.equal(frame({
    candidate: [prediction('knife-v2', 'Dao'), prediction('knife-v2', 'Điện thoại')],
  }).agreement, false);
});

test('production-only and candidate-only are kept apart', () => {
  // They are different failures with different costs: one is a potential new
  // miss, the other a potential new false alarm. Collapsing them into
  // "disagreement" loses the distinction that decides whether a candidate is
  // safer or noisier.
  const observation = frame({
    production: [prediction('knife-v1', 'Dao'), prediction('knife-v1', 'Người')],
    candidate: [prediction('knife-v2', 'Người'), prediction('knife-v2', 'Điện thoại')],
  });
  assert.deepEqual([...observation.productionOnly], ['Dao'], 'the candidate would have stayed silent about this');
  assert.deepEqual([...observation.candidateOnly], ['Điện thoại'], 'the candidate adds this');
});

test('ground truth is recorded only when a human supplied it', () => {
  assert.equal(frame().groundTruth, null, 'two models agreeing is not evidence that either is right');
  assert.deepEqual([...(frame({ groundTruth: ['Dao'] }).groundTruth ?? [])], ['Dao']);
});

/* -- production always wins the hardware ---------------------------------- */

test('shadow stands down entirely while production is slow', () => {
  // A monitoring system that drops frames because it was evaluating a model
  // that is not even deployed has its priorities backwards.
  const state = createShadowSchedulerState();
  const result = shouldRunShadow(state, {
    productionLatencyMs: DEFAULT_SHADOW_BUDGET.productionLatencyCeilingMs + 1,
    lastCandidateLatencyMs: 5,
  });
  assert.equal(result.decision.run, false);
  assert.equal(result.state.skippedForBudget, 1);
  assert.match(result.state.standDownReason ?? '', /production đang chậm/);
});

test('a stand-down is counted, not waited out', () => {
  let state = createShadowSchedulerState();
  for (let index = 0; index < 50; index += 1) {
    const result = shouldRunShadow(state, { productionLatencyMs: 999, lastCandidateLatencyMs: null });
    state = result.state;
    assert.equal(result.decision.run, false);
  }
  assert.equal(state.skippedForBudget, 50);
  assert.equal(state.scored, 0);
});

test('only one frame in N is scored', () => {
  let state = createShadowSchedulerState();
  let ran = 0;
  for (let index = 0; index < 100; index += 1) {
    const result = shouldRunShadow(state, { productionLatencyMs: 10, lastCandidateLatencyMs: 5 });
    state = result.state;
    if (result.decision.run) ran += 1;
  }
  assert.equal(ran, 100 / DEFAULT_SHADOW_BUDGET.sampleEveryNthFrame);
});

test('a slow candidate samples less often, and never stops silently', () => {
  let state = createShadowSchedulerState();
  for (let index = 0; index < 60; index += 1) {
    state = shouldRunShadow(state, {
      productionLatencyMs: 10,
      lastCandidateLatencyMs: DEFAULT_SHADOW_BUDGET.candidateLatencyCeilingMs + 50,
    }).state;
  }
  assert.ok(state.interval > DEFAULT_SHADOW_BUDGET.sampleEveryNthFrame, 'the interval must back off');
  // Bounded, so it degrades to "almost never" rather than to a silent nothing
  // that looks like a bug.
  assert.ok(state.interval <= DEFAULT_SHADOW_BUDGET.maxSampleInterval);
});

test('sampling recovers once the candidate is fast again', () => {
  let state = createShadowSchedulerState();
  for (let index = 0; index < 30; index += 1) {
    state = shouldRunShadow(state, { productionLatencyMs: 10, lastCandidateLatencyMs: 500 }).state;
  }
  const backedOff = state.interval;
  state = shouldRunShadow(state, { productionLatencyMs: 10, lastCandidateLatencyMs: 5 }).state;
  assert.ok(state.interval < backedOff);
  assert.equal(state.interval, DEFAULT_SHADOW_BUDGET.sampleEveryNthFrame);
});

test('the budget is checked before the candidate runs, not after', () => {
  // A check that happens once the work is done has saved nothing, so the
  // decision must be derivable without any candidate output.
  const result = shouldRunShadow(createShadowSchedulerState(), {
    productionLatencyMs: 999,
    lastCandidateLatencyMs: null,
  });
  assert.equal(result.decision.run, false);
});

/* -- summary -------------------------------------------------------------- */

const observation = (over: Partial<ShadowObservation> = {}): ShadowObservation => ({
  ...frame(),
  ...over,
});

test('agreement rate and accuracy are separate numbers', () => {
  // "The candidate agrees with production 94% of the time" is a similarity
  // measurement, not an accuracy one.
  const summary = summarizeShadowRun([
    observation({ agreement: true }),
    observation({ agreement: false, candidateLabels: ['Điện thoại'], candidateOnly: ['Điện thoại'], productionOnly: ['Dao'] }),
  ]);
  assert.equal(summary.frames, 2);
  assert.equal(summary.agreementRate, 0.5);
  assert.equal(summary.productionCorrect, null, 'no human ruled on these frames');
  assert.equal(summary.candidateCorrect, null);
});

test('accuracy is reported only over frames a human ruled on', () => {
  const summary = summarizeShadowRun([
    observation({ groundTruth: ['Dao'], productionLabels: ['Dao'], candidateLabels: ['Dao'] }),
    observation({ groundTruth: ['Điện thoại'], productionLabels: ['Dao'], candidateLabels: ['Điện thoại'] }),
    observation({ groundTruth: null }),
  ]);
  assert.equal(summary.groundTruthFrames, 2);
  assert.equal(summary.productionCorrect, 1);
  assert.equal(summary.candidateCorrect, 2);
});

test('new misses and new false alarms are counted separately', () => {
  const summary = summarizeShadowRun([
    observation({ productionOnly: ['Dao'], candidateOnly: [] }),
    observation({ productionOnly: ['Dao'], candidateOnly: ['Điện thoại'] }),
  ]);
  assert.deepEqual(summary.productionOnly, { Dao: 2 });
  assert.deepEqual(summary.candidateOnly, { 'Điện thoại': 1 });
});

test('the summary breaks down per camera', () => {
  const summary = summarizeShadowRun([
    observation({ cameraId: 'CAM-01', agreement: true }),
    observation({ cameraId: 'CAM-02', agreement: false }),
    observation({ cameraId: 'CAM-02', agreement: false }),
  ]);
  assert.deepEqual(summary.byCamera, {
    'CAM-01': { frames: 1, agreements: 1 },
    'CAM-02': { frames: 2, agreements: 0 },
  });
});

test('an empty run reports zero rather than dividing by it', () => {
  const summary = summarizeShadowRun([]);
  assert.equal(summary.frames, 0);
  assert.equal(summary.agreementRate, 0);
  assert.equal(summary.meanCandidateLatencyMs, null);
  assert.equal(summary.candidateCorrect, null);
});
