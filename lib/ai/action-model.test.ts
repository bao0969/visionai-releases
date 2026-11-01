import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTION_FEATURES } from './action-features.ts';
import { parseActionModel, predictActionProba } from './action-model.ts';

const CLASSES = ['fighting', 'falling', 'walking'];
const head = {
  schema: 'visionai.action_model.v1',
  classes: CLASSES,
  danger_classes: ['fighting', 'falling'],
  model_classes: [0, 1, 2],
  features: ACTION_FEATURES,
  thresholds: { fighting: 0.4, falling: 0.9 },
  cadence: 'browser',
  window: { seconds: 3, stride_s: 0.5, min_samples: 4, min_span_s: 1 },
};
const zeros = () => new Array(ACTION_FEATURES).fill(0);

test('a linear model standardises, then takes a softmax', () => {
  const coef = [zeros(), zeros(), zeros()];
  coef[0][5] = 2;
  const model = parseActionModel({ ...head, kind: 'logreg', mean: zeros(), scale: new Array(ACTION_FEATURES).fill(2),
    coef, intercept: [0, 0, Math.log(2)] });
  const x = zeros();
  x[5] = Math.log(4); // scaled: ln(4)/2, times 2 -> ln(4)
  const [fight, fall, walk] = predictActionProba(model, x);
  assert.ok(Math.abs(fight - 4 / 7) < 1e-12);
  assert.ok(Math.abs(fall - 1 / 7) < 1e-12);
  assert.ok(Math.abs(walk - 2 / 7) < 1e-12);
});

test('trees go left when x <= threshold and add their leaf to their class', () => {
  const tree = (k: number, value: number) => ({ k, f: [7, -1, -1], t: [0.5, 0, 0], l: [1, 0, 0], r: [2, 0, 0], v: [0, 0, value] });
  const model = parseActionModel({ ...head, kind: 'hgb', baseline: [0, 0, 0], trees: [tree(0, 3), tree(2, 1)] });
  const x = zeros();
  x[7] = 0.5;
  assert.deepEqual(predictActionProba(model, x).map((p) => p.toFixed(6)), ['0.333333', '0.333333', '0.333333']);
  x[7] = 0.6;
  const p = predictActionProba(model, x);
  const z = [Math.exp(3), 1, Math.exp(1)];
  const sum = z[0] + z[1] + z[2];
  p.forEach((value, i) => assert.ok(Math.abs(value - z[i] / sum) < 1e-12));
});

test('classes the model never saw get zero probability', () => {
  const model = parseActionModel({ ...head, danger_classes: ['fighting'], model_classes: [0, 2], kind: 'logreg', mean: zeros(),
    scale: new Array(ACTION_FEATURES).fill(1), coef: [zeros()], intercept: [0] });
  const p = predictActionProba(model, zeros());
  assert.deepEqual(p, [0.5, 0, 0.5]);
});

test('a target never present during training cannot be activated', () => {
  assert.throws(() => parseActionModel({ ...head, model_classes: [0, 2], kind: 'logreg', mean: zeros(),
    scale: zeros().map(() => 1), coef: [zeros()], intercept: [0] }), /chưa được train/);
});

test('a model for another feature layout, window or broken tree is refused', () => {
  const ok = { ...head, kind: 'logreg', mean: zeros(), scale: zeros().map(() => 1), coef: [zeros(), zeros(), zeros()], intercept: [0, 0, 0] };
  assert.doesNotThrow(() => parseActionModel(ok));
  assert.throws(() => parseActionModel({ ...ok, features: 229 }), /đặc trưng/);
  assert.throws(() => parseActionModel({ ...ok, window: { ...head.window, seconds: 2 } }), /cửa sổ/);
  assert.throws(() => parseActionModel({ ...ok, thresholds: { fighting: 1.2, falling: 0.5 } }), /ngưỡng/);
  assert.throws(() => parseActionModel({ ...ok, coef: [zeros()] }), /hệ số/);
  assert.throws(() => parseActionModel({ ...head, kind: 'hgb', baseline: [0, 0, 0],
    trees: [{ k: 0, f: [3, -1], t: [0, 0], l: [0, 0], r: [1, 0], v: [0, 1] }] }), /cây/);
  assert.throws(() => parseActionModel({ ...ok, schema: 'other' }), /schema/);
});
