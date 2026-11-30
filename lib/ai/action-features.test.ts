import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACTION_FEATURES, ACTION_FEATURES_V2, actionWindowFeatures, actionWindowFeaturesV2, type ActionSample, type ActionSkeleton } from './action-features.ts';
import { parseActionModel, predictActionProba } from './action-model.ts';

/** Written by `training/train_pose_action.py --fixture` from held-out test clips
 * at the browser's pose cadence: skeletons, the features Python computed and the
 * exported model's probabilities. Either side changing alone fails here. */
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/action-shadow-parity.json', import.meta.url), 'utf8')) as {
  windows: Array<{ sample_id: string; clip_class: string; kp: number[][][][]; present: number[][]; t: number[];
    features: number[]; proba: number[] }>;
};
const model = parseActionModel(JSON.parse(readFileSync(new URL('../../public/models/action-shadow/model.json', import.meta.url), 'utf8')));

function samples(window: (typeof fixture.windows)[number]): ActionSample[] {
  return window.t.map((t, i) => ({
    t,
    slots: [0, 1].map((slot) => (window.present[i][slot]
      ? window.kp[i][slot].map((joint) => [joint[0], joint[1], joint[2]] as const) as ActionSkeleton
      : null)) as [ActionSkeleton | null, ActionSkeleton | null],
  }));
}

test('the fixture covers active trial classes and normal clips', () => {
  const classes = new Set(fixture.windows.map((window) => window.clip_class));
  for (const name of [...model.danger_classes, 'walking']) assert.ok(classes.has(name), name);
});

test('TypeScript features equal the Python features on the same skeletons', () => {
  for (const window of fixture.windows) {
    const features = actionWindowFeatures(samples(window));
    assert.ok(features, window.sample_id);
    assert.equal(features.length, ACTION_FEATURES);
    features.forEach((value, i) => {
      const expected = window.features[i];
      assert.ok(Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
        `${window.sample_id} feature ${i}: ${value} vs ${expected}`);
    });
  }
});

test('the exported model gives the probabilities scikit-learn gave', () => {
  for (const window of fixture.windows) {
    const proba = predictActionProba(model, actionWindowFeatures(samples(window))!);
    proba.forEach((value, i) => assert.ok(Math.abs(value - window.proba[i]) <= 1e-6,
      `${window.sample_id} class ${model.classes[i]}: ${value} vs ${window.proba[i]}`));
  }
});

test('a window spanning under a second, or with too few samples, is not scored', () => {
  const window = samples(fixture.windows[0]);
  assert.equal(actionWindowFeatures(window.slice(0, 3)), null);
  const squeezed = window.slice(0, 4).map((sample, i) => ({ ...sample, t: i * 0.2 }));
  assert.equal(actionWindowFeatures(squeezed), null);
});

/** Written by E:\du-an-work\fall-claude\make_v2_fixture.py from validation windows of public clips with
 * training/pose_action_features_v2.py: v1-scorable windows, windows only the fall block scores (pose lost
 * at the window end), two tracked slots and unscorable ones. */
const v2Fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/action-features-v2-parity.json', import.meta.url), 'utf8')) as {
  windows: Array<{ sample_id: string; kind: string; kp: number[][][][]; present: number[][]; t: number[]; features: number[] | null }>;
};

test('v2 features equal the Python v2 features, including windows v1 cannot score', () => {
  const kinds = new Set(v2Fixture.windows.map((window) => window.kind));
  for (const kind of ['both', 'fall_only', 'two_slots', 'none']) assert.ok(kinds.has(kind), kind);
  for (const window of v2Fixture.windows) {
    const features = actionWindowFeaturesV2(samples(window as unknown as (typeof fixture.windows)[number]));
    if (window.features === null) {
      assert.equal(features, null, window.sample_id);
      continue;
    }
    assert.ok(features, window.sample_id);
    assert.equal(features.length, ACTION_FEATURES_V2);
    if (window.kind === 'fall_only') assert.equal(actionWindowFeatures(samples(window as unknown as (typeof fixture.windows)[number])), null);
    features.forEach((value, i) => {
      const expected = window.features![i];
      assert.ok(Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
        `${window.sample_id} v2 feature ${i}: ${value} vs ${expected}`);
    });
  }
});

test('a v2 model needs v2 features and a v1 model keeps v1', () => {
  const raw = JSON.parse(readFileSync(new URL('../../public/models/action-shadow/model.json', import.meta.url), 'utf8'));
  assert.throws(() => parseActionModel({ ...raw, schema: 'visionai.action_model.v2' }), /đặc trưng/);
  assert.equal(parseActionModel(raw).schema, 'visionai.action_model.v1');
});

test('the shipped v2 fall model parses as a fall-only v2 model', () => {
  const model = parseActionModel(JSON.parse(readFileSync(new URL('../../public/models/action-shadow/fall-v2.json', import.meta.url), 'utf8')));
  assert.equal(model.schema, 'visionai.action_model.v2');
  assert.equal(model.features, ACTION_FEATURES_V2);
  assert.deepEqual(model.danger_classes, ['falling']);
});
