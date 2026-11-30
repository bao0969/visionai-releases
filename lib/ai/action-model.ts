/**
 * The action shadow's classifier, evaluated from the JSON that
 * `training/train_pose_action.py --export` writes.
 *
 * Two shapes: a standardised linear model, or scikit-learn gradient-boosted
 * trees flattened to arrays (a numeric split goes left when x <= threshold,
 * exactly as HistGradientBoostingClassifier predicts). The training script
 * checks its own numpy copy of this arithmetic against scikit-learn before it
 * writes the file, and the parity fixture checks this copy against both.
 *
 * Nothing here alerts. The output is a probability per class for the shadow
 * tally in lib/ai/action-shadow.ts.
 */

import { ACTION_FEATURES, ACTION_FEATURES_V2, ACTION_MIN_SAMPLES, ACTION_MIN_SPAN_S, ACTION_STRIDE_S, ACTION_WINDOW_S } from './action-features.ts';

/** Legacy name: running is a motion class, not a danger/automatic alert. */
export type ActionDangerClass = 'fighting' | 'falling' | 'running';

type Tree = Readonly<{ k: number; f: readonly number[]; t: readonly number[]; l: readonly number[]; r: readonly number[]; v: readonly number[] }>;

type Head = Readonly<{
  /** v1: lib/ai/action-features.ts actionWindowFeatures; v2: actionWindowFeaturesV2 (v1 + fall block). */
  schema: 'visionai.action_model.v1' | 'visionai.action_model.v2';
  classes: readonly string[];
  danger_classes: readonly ActionDangerClass[];
  model_classes: readonly number[];
  features: number;
  thresholds: Readonly<Record<ActionDangerClass, number>>;
  cadence: 'native' | 'browser';
  window: Readonly<{ seconds: number; stride_s: number; min_samples: number; min_span_s: number }>;
}>;

export type ActionModel = Head & (
  | Readonly<{ kind: 'logreg'; mean: readonly number[]; scale: readonly number[]; coef: readonly (readonly number[])[]; intercept: readonly number[] }>
  | Readonly<{ kind: 'hgb'; baseline: readonly number[]; trees: readonly Tree[] }>
);

const isNumbers = (value: unknown, length?: number): value is number[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item))
  && (length === undefined || value.length === length);

/** Refuses a model built for another feature layout or window: its numbers
 * would be computed on inputs it was never trained on. */
export function parseActionModel(raw: unknown): ActionModel {
  const model = raw as ActionModel;
  const fail = (why: string): never => {
    throw new Error(`Model hành động không hợp lệ: ${why}.`);
  };
  if (!model || typeof model !== 'object'
    || (model.schema !== 'visionai.action_model.v1' && model.schema !== 'visionai.action_model.v2')) fail('sai schema');
  const expected = model.schema === 'visionai.action_model.v2' ? ACTION_FEATURES_V2 : ACTION_FEATURES;
  if (model.features !== expected) fail(`cần ${expected} đặc trưng, model có ${model.features}`);
  const w = model.window;
  if (!w || w.seconds !== ACTION_WINDOW_S || w.stride_s !== ACTION_STRIDE_S
    || w.min_samples !== ACTION_MIN_SAMPLES || w.min_span_s !== ACTION_MIN_SPAN_S) fail('cửa sổ thời gian khác bản port');
  if (!Array.isArray(model.classes) || !model.classes.every((name) => typeof name === 'string')) fail('thiếu lớp');
  if (!isNumbers(model.model_classes) || !model.model_classes.every((c) => Number.isInteger(c) && c >= 0 && c < model.classes.length)) {
    fail('model_classes sai');
  }
  if (!Array.isArray(model.danger_classes) || !model.danger_classes.length
    || new Set(model.danger_classes).size !== model.danger_classes.length
    || model.danger_classes.some((name) => !['fighting', 'falling', 'running'].includes(name))) fail('lớp được chấm sai');
  for (const name of model.danger_classes) {
    if (!model.classes.includes(name)) fail(`thiếu lớp ${name}`);
    if (!model.model_classes.includes(model.classes.indexOf(name))) fail(`lớp ${name} chưa được train`);
    const threshold = model.thresholds?.[name];
    if (typeof threshold !== 'number' || !(threshold > 0 && threshold < 1)) fail(`ngưỡng ${name} sai`);
  }
  const k = model.model_classes.length;
  if (model.kind === 'logreg') {
    if (!isNumbers(model.mean, expected) || !isNumbers(model.scale, expected)) fail('thiếu chuẩn hoá');
    const rows = k === 2 ? 1 : k;
    if (!Array.isArray(model.coef) || model.coef.length !== rows || !model.coef.every((row) => isNumbers(row, expected))
      || !isNumbers(model.intercept, rows)) fail('hệ số sai kích thước');
  } else if (model.kind === 'hgb') {
    const perIteration = k === 2 ? 1 : k;
    if (!isNumbers(model.baseline, perIteration) || !Array.isArray(model.trees) || !model.trees.length) fail('thiếu cây');
    for (const tree of model.trees) {
      const size = tree.f?.length;
      if (!size || ![tree.t, tree.l, tree.r, tree.v].every((column) => isNumbers(column, size))
        || !Number.isInteger(tree.k) || tree.k < 0 || tree.k >= perIteration
        || tree.f.some((f, i) => f >= expected || (f >= 0 && !(tree.l[i] > i && tree.r[i] > i && tree.r[i] < size)))) {
        fail('cây sai cấu trúc');
      }
    }
  } else {
    fail('loại model lạ');
  }
  return { ...model, thresholds: {
    fighting: model.thresholds.fighting ?? 1, falling: model.thresholds.falling ?? 1, running: model.thresholds.running ?? 1,
  } };
}

function softmax(z: readonly number[]): number[] {
  const top = Math.max(...z);
  const e = z.map((value) => Math.exp(value - top));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((value) => value / sum);
}

const sigmoidPair = (z: number) => {
  const p = 1 / (1 + Math.exp(-z));
  return [1 - p, p];
};

/** Probability of every class in `model.classes`; classes the model never saw get 0. */
export function predictActionProba(model: ActionModel, features: readonly number[]): number[] {
  if (features.length !== model.features) throw new Error('Sai số đặc trưng.');
  let sub: number[];
  if (model.kind === 'logreg') {
    const scaled = features.map((x, j) => (x - model.mean[j]) / model.scale[j]);
    const z = model.coef.map((row, k) => row.reduce((sum, w, j) => sum + w * scaled[j], 0) + model.intercept[k]);
    sub = z.length === 1 ? sigmoidPair(z[0]) : softmax(z);
  } else {
    const raw = [...model.baseline];
    for (const tree of model.trees) {
      let node = 0;
      while (tree.f[node] >= 0) node = features[tree.f[node]] <= tree.t[node] ? tree.l[node] : tree.r[node];
      raw[tree.k] += tree.v[node];
    }
    sub = raw.length === 1 ? sigmoidPair(raw[0]) : softmax(raw);
  }
  const proba = new Array(model.classes.length).fill(0);
  model.model_classes.forEach((index, i) => {
    proba[index] = sub[i];
  });
  return proba;
}
