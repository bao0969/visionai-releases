import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTION_FEATURES, type ActionSkeleton } from './action-features.ts';
import { parseActionModel } from './action-model.ts';
import { ActionShadow, describeActionShadow } from './action-shadow.ts';

/** Upright person with hips at (x, y), every joint visible. */
function person(x: number, y = 200): ActionSkeleton {
  return Array.from({ length: 33 }, (_v, joint) => {
    const shoulder = joint === 11 || joint === 12;
    const hip = joint === 23 || joint === 24;
    const side = joint % 2 ? -10 : 10;
    return [x + side, shoulder ? y - 50 : hip ? y : y - 25 + (joint % 5) * 15, 0.9] as const;
  });
}

/** Every window gets the same answer: `fight` probability of fighting. */
function constantModel(fight: number) {
  const zeros = new Array(ACTION_FEATURES).fill(0);
  const other = (1 - fight) / 2;
  return parseActionModel({
    schema: 'visionai.action_model.v1', classes: ['fighting', 'falling', 'walking'],
    danger_classes: ['fighting', 'falling'], model_classes: [0, 1, 2], features: ACTION_FEATURES,
    thresholds: { fighting: 0.5, falling: 0.5 }, cadence: 'browser',
    window: { seconds: 3, stride_s: 0.5, min_samples: 4, min_span_s: 1 },
    kind: 'logreg', mean: zeros, scale: zeros.map(() => 1), coef: [zeros, zeros, zeros],
    intercept: [Math.log(fight), Math.log(other), Math.log(other)],
  });
}

test('no window before four samples over a second; then every run is scored', () => {
  const shadow = new ActionShadow(constantModel(0.1), () => 0);
  for (let i = 0; i < 3; i += 1) shadow.observe(1000 + i * 400, [{ trackId: 1, skeleton: person(100) }]);
  assert.equal(shadow.summary().windowsScored, 0);
  shadow.observe(2200, [{ trackId: 1, skeleton: person(100) }]);
  shadow.observe(2600, [{ trackId: 1, skeleton: person(100) }]);
  const summary = shadow.summary();
  assert.equal(summary.windowsScored, 2);
  assert.deepEqual(summary.events, { fighting: 0, falling: 0, running: 0 });
  assert.ok(Math.abs(summary.monitoredSeconds - 1.6) < 1e-9);
  assert.ok(Math.abs((summary.medianRunGapS ?? 0) - 0.4) < 1e-9);
});

test('flags of one class close in time are one event, whoever they came from', () => {
  let wall = 1_700_000_000_000;
  const shadow = new ActionShadow(constantModel(0.9), () => wall);
  for (let i = 0; i < 10; i += 1) {
    wall += 400;
    shadow.observe(i * 400, [{ trackId: 1, skeleton: person(100) }, { trackId: 2, skeleton: person(160) }]);
  }
  let summary = shadow.summary();
  assert.equal(summary.events.fighting, 1);
  assert.deepEqual([...summary.recent[0].trackIds].sort(), [1, 2]);
  assert.ok(summary.flaggedWindows.fighting >= 2 * 7);
  // Ten seconds of nobody, then the same pair again: a second event.
  for (let i = 0; i < 6; i += 1) shadow.observe(14_000 + i * 400, [{ trackId: 1, skeleton: person(100) }]);
  summary = shadow.summary();
  assert.equal(summary.events.fighting, 2);
  assert.match(describeActionShadow(summary), /không cảnh báo.*đánh nhau 2 lần/);
});

test('out-of-order runs are ignored and a tracker reset forgets identities, not counts', () => {
  const shadow = new ActionShadow(constantModel(0.9), () => 0);
  for (let i = 0; i < 5; i += 1) shadow.observe(i * 400, [{ trackId: 3, skeleton: person(100) }]);
  const before = shadow.summary();
  shadow.observe(1000, [{ trackId: 3, skeleton: person(100) }]);
  assert.deepEqual(shadow.summary(), before);
  shadow.resetTracks();
  shadow.observe(30_000, [{ trackId: 3, skeleton: person(100) }]);
  assert.equal(shadow.summary().windowsScored, before.windowsScored);
  assert.equal(shadow.summary().events.fighting, 1);
});

test('a person with no pose in most runs is not scored', () => {
  const shadow = new ActionShadow(constantModel(0.9), () => 0);
  for (let i = 0; i < 8; i += 1) {
    shadow.observe(i * 400, [{ trackId: 1, skeleton: i % 3 === 0 ? person(100) : null }]);
  }
  assert.equal(shadow.summary().windowsScored, 0);
});

test('live trial results expire on missing pose, frozen frames and camera changes', () => {
  const shadow = new ActionShadow(constantModel(0.9), () => 0);
  for (let i = 0; i < 5; i += 1) shadow.observe(i * 400, [{ trackId: 3, skeleton: person(100) }]);
  const score = shadow.latest(1600)[0];
  assert.equal(score.trackId, 3);
  assert.deepEqual(score.detected, ['fighting']);
  assert.ok(Math.abs(score.probabilities.fighting - 0.9) < 1e-9);
  assert.equal(shadow.latest(3600).length, 1);
  assert.equal(shadow.latest(3601).length, 0);
  assert.equal(shadow.latest(1500).length, 0, 'future results are never displayed');
  shadow.resetTracks();
  assert.equal(shadow.latest(1600).length, 0);
  assert.equal(shadow.summary().events.fighting, 1, 'reset preserves past counts');
});

test('a new camera track cannot be merged into the previous camera episode', () => {
  const shadow = new ActionShadow(constantModel(0.9), () => 0);
  for (let i = 0; i < 5; i += 1) shadow.observe(i * 400, [{ trackId: 1, skeleton: person(100) }]);
  shadow.resetTracks();
  for (let i = 0; i < 5; i += 1) shadow.observe(2000 + i * 400, [{ trackId: 1, skeleton: person(100) }]);
  assert.equal(shadow.summary().events.fighting, 2);
});
