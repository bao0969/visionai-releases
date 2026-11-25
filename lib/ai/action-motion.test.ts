import assert from 'node:assert/strict';
import test from 'node:test';
import { actionMotionEvidence, fallTrajectory, sampledFallTransition } from './action-motion.ts';
import { ACTION_FEATURES, type ActionSample, type ActionSkeleton } from './action-features.ts';
import { parseActionModel } from './action-model.ts';
import { ActionShadow } from './action-shadow.ts';

function pose(kind: 'standing' | 'bent' | 'sitting' | 'lying' | 'running', step = 0): ActionSkeleton {
  const result = Array.from({ length: 33 }, () => [100, 175, 0.95]);
  result[11] = [90, 150, 0.95]; result[12] = [110, 150, 0.95];
  result[23] = [90, 200, 0.95]; result[24] = [110, 200, 0.95];
  result[25] = [90, 240, 0.95]; result[26] = [110, 240, 0.95];
  result[27] = [90, 280, 0.95]; result[28] = [110, 280, 0.95];
  if (kind === 'bent') { result[11] = [140, 195, 0.95]; result[12] = [160, 195, 0.95]; }
  if (kind === 'sitting') for (const joint of [11, 12, 23, 24]) result[joint][1] += 45;
  if (kind === 'lying') {
    result[11] = [40, 260, 0.95]; result[12] = [60, 260, 0.95];
    result[23] = [90, 260, 0.95]; result[24] = [110, 260, 0.95];
    result[25] = [140, 260, 0.95]; result[26] = [160, 260, 0.95];
    result[27] = [190, 260, 0.95]; result[28] = [210, 260, 0.95];
  }
  if (kind === 'running') for (const j of [25, 26, 27, 28]) result[j][0] += (j % 2 ? -1 : 1) * (step % 2 ? -35 : 35);
  return result.map((joint) => joint as unknown as readonly [number, number, number]);
}

function samples(kinds: Parameters<typeof pose>[0][]): ActionSample[] {
  return kinds.map((kind, i) => ({ t: i * 0.4, slots: [pose(kind, i), null] }));
}

function model(target: 'falling' | 'running') {
  const zeros = new Array(ACTION_FEATURES).fill(0);
  return parseActionModel({ schema: 'visionai.action_model.v1', classes: ['falling', 'running', 'walking'],
    danger_classes: ['falling', 'running'], model_classes: [0, 1, 2], features: ACTION_FEATURES,
    thresholds: { falling: 0.8, running: 0.8 }, cadence: 'browser',
    window: { seconds: 3, stride_s: 0.5, min_samples: 4, min_span_s: 1 },
    kind: 'logreg', mean: zeros, scale: zeros.map(() => 1), coef: [zeros, zeros, zeros],
    intercept: ['falling', 'running', 'walking'].map((kind) => Math.log(kind === target ? 0.98 : 0.01)),
  });
}

test('already lying, standing or sitting still is not a new fall', () => {
  for (const kind of ['lying', 'standing', 'sitting', 'bent'] as const) {
    assert.equal(actionMotionEvidence(samples(new Array(8).fill(kind))).fallTransition, false, kind);
  }
  assert.equal(actionMotionEvidence(samples(['standing', 'standing', 'standing', 'standing', 'lying', 'lying', 'lying', 'lying'])).fallTransition, true);
});

test('a fast posture change is only a candidate: bending and sitting down are left to the trained classifier', () => {
  // Since 2026-11-25 the motion check is a transition detector, not a fall
  // classifier. Quick bending or sitting passes it; on real clips the trained
  // score rejects them (reports/fall-transition-20261125.md: 0 false alarms on
  // bending, sitting down, kneeling and picking up across validation and test).
  for (const kind of ['bent', 'sitting'] as const) {
    assert.equal(actionMotionEvidence(samples(['standing', 'standing', 'standing', 'standing', kind, kind, kind, kind])).fallTransition, true, kind);
  }
  const shadow = new ActionShadow(model('running'), () => 0);
  for (const [i, sample] of samples(['standing', 'standing', 'standing', 'standing', 'bent', 'bent', 'bent', 'bent']).entries()) {
    shadow.observe(i * 400, [{ trackId: 1, skeleton: sample.slots[0] }]);
  }
  assert.equal(shadow.summary().events.falling, 0, 'a low fall score never confirms a fall, whatever the motion');
});

test('falling backwards off a chair rotates the torso without dropping the hips and still counts', () => {
  const seated = pose('sitting');
  const tipped = seated.map((joint, j) => ([11, 12].includes(j) ? [joint[0] - 70, seated[23][1] + 10, joint[2]] : [...joint]) as unknown as readonly [number, number, number]);
  const sequence = samples(['sitting', 'sitting', 'sitting', 'sitting']).concat(
    [4, 5, 6, 7].map((i) => ({ t: i * 0.4, slots: [tipped, null] as [ActionSkeleton, null] })));
  assert.equal(actionMotionEvidence(sequence).fallTransition, true);
});

test('running needs visible moving alternating legs; standing, waving and missing legs are rejected', () => {
  assert.equal(actionMotionEvidence(samples(new Array(8).fill('standing'))).runningMotion, false);
  const run = samples(new Array(8).fill('running'));
  assert.equal(actionMotionEvidence(run).runningMotion, true);
  const hidden = run.map((sample) => ({ ...sample, slots: [sample.slots[0]!.map((joint, j) =>
    [joint[0], joint[1], j >= 25 ? 0 : joint[2]] as const), null] as const }));
  assert.equal(actionMotionEvidence(hidden).runningMotion, false);
  const impulse = samples(['standing', 'standing', 'standing', 'running', 'standing', 'standing', 'standing', 'standing']);
  assert.equal(actionMotionEvidence(impulse).runningMotion, false, 'one leg impulse is not cyclic gait');
});

test('a high score alone cannot emit fall or running detections', () => {
  for (const target of ['falling', 'running'] as const) {
    const shadow = new ActionShadow(model(target), () => 0);
    for (let i = 0; i < 15; i++) shadow.observe(i * 400, [{ trackId: 1, skeleton: pose('standing') }]);
    assert.equal(shadow.summary().events[target], 0);
    assert.deepEqual(shadow.latest(5600)[0].detected, []);
  }
});

test('front-facing running in place does not require sampled ankles to cross', () => {
  const frontal = samples(new Array(8).fill('standing')).map((sample, i) => ({...sample,
    slots: [sample.slots[0]!.map((joint,j) => [joint[0], joint[1]
      + ([25,26].includes(j) ? (j===25?1:-1)*(i%2?20:-20)
        : [27,28].includes(j) ? (j===27?1:-1)*(i%2?2:-2) : 0),joint[2]] as const),null] as const}));
  assert.equal(actionMotionEvidence(frontal).runningMotion,true);
});

test('remembering a fall transition cannot repeatedly flag static lying later', () => {
  const shadow = new ActionShadow(model('falling'),()=>0);
  for (const [i,sample] of samples(['standing','standing','standing','standing',...new Array(30).fill('lying')]).entries()) {
    shadow.observe(i*400,[{trackId:1,skeleton:sample.slots[0]}]);
  }
  assert.equal(shadow.summary().events.falling,1);
  assert.deepEqual(shadow.latest(13200)[0].detected,[]);
});

test('slowly lying down lacks the fast downward motion of a fall', () => {
  const from=pose('standing'),to=pose('lying');
  const slow: ActionSample[]=Array.from({length:21},(_,i)=>({t:i*0.4,slots:[from.map((joint,j)=>[
    joint[0]+(to[j][0]-joint[0])*i/20,joint[1]+(to[j][1]-joint[1])*i/20,joint[2],
  ] as const),null]}));
  assert.equal(actionMotionEvidence(slow).fallTransition,false);
});

test('confirmed motion is per track and requires sustained evidence across distinct runs', () => {
  const shadow = new ActionShadow(model('running'), () => 0);
  for (let i = 0; i < 4; i++) shadow.observe(i * 400, [{ trackId: 1, skeleton: pose('running', i) }]);
  assert.equal(shadow.summary().events.running, 0, 'first scorable run is only pending');
  for (let i = 4; i < 9; i++) shadow.observe(i * 400, [
    { trackId: 1, skeleton: pose('running', i) }, { trackId: 2, skeleton: pose('standing') },
  ]);
  assert.equal(shadow.summary().events.running, 1);
  assert.deepEqual(shadow.latest(3200).find((score) => score.trackId === 2)!.detected, []);
  shadow.resetTracks();
  shadow.observe(4000, [{ trackId: 1, skeleton: pose('running') }]);
  assert.equal(shadow.latest(4000).length, 0);
});

test('a new fall confirms quickly but a missing pose breaks running confirmation', () => {
  const fall = new ActionShadow(model('falling'), () => 0);
  for (let i = 0; i < 4; i++) fall.observe(i * 400, [{ trackId: 1, skeleton: pose('standing') }]);
  fall.observe(1600, [{ trackId: 1, skeleton: pose('lying') }]);
  assert.equal(fall.summary().events.falling, 0);
  fall.observe(2000, [{ trackId: 1, skeleton: pose('lying') }]);
  assert.equal(fall.summary().events.falling, 1);
  const confirmed = fall.latestFalls(2_000)[0];
  assert.deepEqual(confirmed, { episode: 1, trackId: 1, captureTimeMs: 2_000, probability: fall.latest(2_000)[0].probabilities.falling });
  assert.deepEqual(fall.latestFalls(1_999), []);
  assert.deepEqual(fall.latestFalls(4_000), [confirmed]);
  assert.deepEqual(fall.latestFalls(4_001), []);
  fall.resetTracks();
  assert.deepEqual(fall.latestFalls(2_000), []);
  assert.equal(fall.summary().events.falling, 1);
  const run = new ActionShadow(model('running'), () => 0);
  for (let i = 0; i < 4; i++) run.observe(i * 400, [{ trackId: 1, skeleton: pose('running', i) }]);
  run.observe(1600, [{ trackId: 1, skeleton: null }]);
  run.observe(2000, [{ trackId: 1, skeleton: pose('running', 5) }]);
  assert.equal(run.summary().events.running, 0);
  run.observe(4000, [{ trackId: 1, skeleton: pose('running', 6) }]);
  assert.equal(run.summary().events.running, 0, 'a long gap cannot complete an old confirmation');
});

test('a pose gap above one second leaves no scorable three-second window', () => {
  const sequence = ['standing', 'standing', 'standing', 'standing', 'lying', 'lying', 'lying', 'lying'] as const;
  const regular = new ActionShadow(model('falling'), () => 0);
  const slow = new ActionShadow(model('falling'), () => 0);
  for (const [index, kind] of sequence.entries()) {
    const observations = [{ trackId: 1, skeleton: pose(kind) }];
    regular.observe(index * 400, observations);
    slow.observe(index * 1_010, observations);
  }
  assert.equal(regular.summary().events.falling, 1);
  assert.equal(slow.summary().posesSeen, sequence.length);
  assert.equal(slow.summary().windowsScored, 0);
});

test('fall motion with sparse sampling still needs a visible descent into a lower posture', () => {
  const prior = samples(['standing', 'standing', 'lying']);
  const sparse = prior.map((sample, index) => ({ ...sample, t: index * 0.8 }));
  assert.equal(actionMotionEvidence(sparse).fallTransition, false);
  assert.equal(sampledFallTransition(sparse), true);
  assert.equal(sampledFallTransition(samples(['lying', 'lying', 'lying'])), false);
  assert.equal(sampledFallTransition(samples(['standing', 'standing', 'sitting'])), false);
  assert.equal(sampledFallTransition(sparse.map((sample, index) => index === 2 ? { ...sample, slots: [null, null] } : sample)), false);
  assert.equal(fallTrajectory(sparse), true);
  assert.equal(fallTrajectory(samples(['standing', 'standing', 'sitting'])), false);
  assert.equal(fallTrajectory(samples(['lying', 'lying', 'lying'])), false);
});

test('the display-only fall preview can confirm one qualifying frame', () => {
  const standard = new ActionShadow(model('falling'), () => 0);
  const preview = new ActionShadow(model('falling'), () => 0, { fallPreview: true });
  for (const engine of [standard, preview]) {
    for (let i = 0; i < 4; i++) engine.observe(i * 400, [{ trackId: 1, skeleton: pose('standing') }]);
    assert.equal(engine.summary().events.falling, 0);
    engine.observe(1600, [{ trackId: 1, skeleton: pose('lying') }]);
  }
  assert.equal(standard.summary().events.falling, 0);
  assert.equal(preview.summary().events.falling, 1);
  assert.equal(preview.latestFalls(1600).length, 1);
});

test('a sharp drop to the floor followed by a second low pose can signal a fall below the classifier threshold', () => {
  const shadow = new ActionShadow(model('running'), () => 0);
  const withHead = (kind: 'standing' | 'lying') => pose(kind).map((joint, index) =>
    index === 0 ? [joint[0], kind === 'lying' ? 260 : 120, joint[2]] as const : joint);
  shadow.observe(0, [{ trackId: 1, skeleton: withHead('standing') }]);
  shadow.observe(750, [{ trackId: 1, skeleton: withHead('lying') }]);
  assert.equal(shadow.summary().events.falling, 0);
  shadow.observe(1500, [{ trackId: 1, skeleton: withHead('lying') }]);
  assert.equal(shadow.summary().events.falling, 1);
  assert.equal(shadow.latestFalls(1500)[0]?.nearFloor, true);
});
