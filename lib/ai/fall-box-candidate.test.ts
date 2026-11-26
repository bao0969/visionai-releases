import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { ActionSkeleton } from './action-features.ts';
import {
  assignPersonBoxes, boxWindowFeatures, descentFeatures, fallWindowSpans, firstFallEvent, parseFallBoxModel,
  scoreFallWindows, type DetectorBox, type FallBoxSample,
} from './fall-box-candidate.ts';

/** Written by `python -m training.export_fall_box_model`: raw samples of four
 * validation clips (two falls, a bed lie-down, a kneel) and, per window and
 * person, the Python box features, descent features and scikit-learn P(fall). */
type Inputs = { t: number[]; present: boolean[][]; skeletons: number[][][][]; boxes: number[][][] };
type Row = { clip: string; start: number; end: number; slot: 0 | 1; p: number; box_features: number[]; descent: number[] };
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/fall-box-parity.json', import.meta.url), 'utf8')) as {
  threshold: number; windows: Array<Row | { clip: string; inputs: Inputs }>;
};
const model = parseFallBoxModel(JSON.parse(readFileSync(new URL('../../reports/fall-box-20261126/model-trees.json', import.meta.url), 'utf8')));
const inputs = new Map(fixture.windows.filter((w): w is { clip: string; inputs: Inputs } => 'inputs' in w).map((w) => [w.clip, w.inputs]));
const rows = fixture.windows.filter((w): w is Row => 'p' in w);

function samples(x: Inputs): FallBoxSample[] {
  return x.t.map((t, i) => ({
    t,
    slots: [0, 1].map((slot) => (x.present[i][slot]
      ? x.skeletons[i][slot].map((j) => [j[0], j[1], j[2]] as const) as ActionSkeleton : null)) as [ActionSkeleton | null, ActionSkeleton | null],
    boxes: x.boxes[i].map((b) => [b[0], b[1], b[2], b[3], b[4]] as DetectorBox),
  }));
}

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('the fixture covers falls and look-alikes', () => {
  assert.equal(inputs.size, 4);
  assert.ok(rows.length >= 40);
  assert.equal(model.threshold, fixture.threshold);
});

test('windows, box and descent features equal Python on the same samples', () => {
  for (const [clip, x] of inputs) {
    const s = samples(x);
    const spans = fallWindowSpans(x.t);
    const expected = rows.filter((r) => r.clip === clip);
    const seen = new Set(expected.map((r) => `${r.start}:${r.end}`));
    for (const key of seen) assert.ok(spans.some(([lo, hi]) => `${lo}:${hi}` === key), `${clip} span ${key}`);
    const boxes = ([0, 1] as const).map((slot) => assignPersonBoxes(s, slot));
    for (const r of expected) {
      boxWindowFeatures(x.t, boxes[r.slot], r.start, r.end).forEach((v, i) => assert.ok(close(v, r.box_features[i]), `${clip} ${r.start}-${r.end}/${r.slot} box ${i}: ${v} vs ${r.box_features[i]}`));
      descentFeatures(x.t, boxes[r.slot], r.end).forEach((v, i) => assert.ok(close(v, r.descent[i]), `${clip} ${r.start}-${r.end}/${r.slot} descent ${i}: ${v} vs ${r.descent[i]}`));
    }
  }
});

test('P(fall) per window and person equals scikit-learn', () => {
  for (const [clip, x] of inputs) {
    const scored = scoreFallWindows(model, samples(x));
    const expected = rows.filter((r) => r.clip === clip);
    assert.equal(scored.length, expected.length, clip);
    scored.forEach((row, i) => {
      assert.equal(row.slot, expected[i].slot);
      assert.ok(Math.abs(row.p - expected[i].p) <= 1e-9, `${clip} window ${i}: ${row.p} vs ${expected[i].p}`);
    });
  }
});

test('fall events: the falls fire, and the bed veto silences the bed lie-down', () => {
  const event = (clip: string, veto: boolean) => firstFallEvent(model, scoreFallWindows(model, samples(inputs.get(clip)!)), veto);
  assert.notEqual(event('gmdcsa24.s3.fall.04', false), null);
  assert.notEqual(event('gmdcsa24.s3.fall.04', true), null);
  assert.notEqual(event('gmdcsa24.s4.adl.10', false), null);
  assert.equal(event('gmdcsa24.s4.adl.10', true), null);
});

test('nothing in the app imports the research candidate', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('../../', import.meta.url).pathname;
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !name.startsWith('fall-box-candidate')
        && readFileSync(path, 'utf8').includes('fall-box-candidate')) offenders.push(path);
    }
  };
  for (const dir of ['app', 'lib', 'electron', 'mobile/src']) { try { walk(join(root, dir)); } catch { /* missing dir */ } }
  assert.deepEqual(offenders, []);
});
