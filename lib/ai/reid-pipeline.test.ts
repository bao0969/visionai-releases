import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { frontOcclusion, meanEmbedding, normalizeReid, reidTensor, selectDiverse, REID_HEIGHT, REID_WIDTH } from './reid-pipeline.ts';
import { REID_MODEL } from '../../app/reid-assets.ts';
import { planBodyTargets, REID_MAX_OCCLUSION } from '../../app/reid-client.ts';
import { curateSamples } from '../../app/enrollment-video.ts';

test('crops become RGB, [0,1], ImageNet-normalised CHW at their batch slot', () => {
  const data = new Uint8ClampedArray(REID_WIDTH * REID_HEIGHT * 4);
  for (let i = 0; i < REID_WIDTH * REID_HEIGHT; i += 1) data.set([255, 0, 128, 255], i * 4);
  const out = new Float32Array(2 * 3 * REID_WIDTH * REID_HEIGHT);
  reidTensor({ data, width: REID_WIDTH, height: REID_HEIGHT }, out, 1);
  const area = REID_WIDTH * REID_HEIGHT;
  assert.equal(out[0], 0, 'slot 0 untouched');
  assert.ok(Math.abs(out[3 * area] - (1 - 0.485) / 0.229) < 1e-5, 'R');
  assert.ok(Math.abs(out[4 * area] - (0 - 0.456) / 0.224) < 1e-5, 'G');
  assert.ok(Math.abs(out[5 * area + 7] - (128 / 255 - 0.406) / 0.225) < 1e-5, 'B');
  assert.throws(() => reidTensor({ data, width: 64, height: 128 }, out));
});

test('embeddings are unit length; degenerate ones are rejected', () => {
  const v = normalizeReid([3, 4]);
  assert.deepEqual(Array.from(v!), [0.6, 0.8].map((x) => Math.fround(x)));
  assert.equal(normalizeReid([0, 0]), null);
  assert.equal(normalizeReid([NaN, 1]), null);
  const mean = meanEmbedding([new Float32Array([1, 0]), new Float32Array([0, 1])])!;
  assert.ok(Math.abs(mean[0] - Math.SQRT1_2) < 1e-6);
});

test('only people in front of a crop (feet lower down) occlude it', () => {
  const me = { x1: 0, y1: 0, x2: 100, y2: 200 };
  assert.equal(frontOcclusion(me, []), 0);
  assert.equal(frontOcclusion(me, [{ x1: 50, y1: 0, x2: 150, y2: 150 }]), 0, 'behind me');
  assert.equal(frontOcclusion(me, [{ x1: 50, y1: 0, x2: 150, y2: 220 }]), 0.5, 'in front, half covered');
  assert.equal(frontOcclusion(me, [{ x1: -50, y1: 0, x2: 150, y2: 250 }]), 1);
});

test('diverse selection keeps the rare views (the back) instead of near-duplicates', () => {
  const front = [0, 1, 2, 3, 4].map((i) => normalizeReid([1, 0.01 * i, 0])!);
  const back = normalizeReid([0, 0, 1])!;
  const chosen = selectDiverse([...front, back], 2, (v) => v);
  assert.equal(chosen.length, 2);
  assert.ok(chosen.includes(back));
});

test('enrolment samples: outliers dropped, rounded, capped', () => {
  const me = [0, 1, 2, 3].map((i) => normalizeReid([1, 0.02 * i, 0])!);
  const intruder = normalizeReid([0, 0, 1])!;
  const kept = curateSamples([...me, intruder], 0.5, 3);
  assert.equal(kept.length, 3);
  assert.ok(kept.every((v) => v[2] === 0), 'the other person is not kept');
  assert.ok(kept.every((v) => v.every((x) => Math.round(x * 1e4) / 1e4 === x)));
  assert.deepEqual(curateSamples([], 0.5, 3), []);
});

test('body targets: clean crops only, least recently embedded first, in bitmap pixels', () => {
  const people = [
    { trackId: 1, x1: 0, y1: 0, x2: 50, y2: 100 },
    { trackId: 2, x1: 200, y1: 0, x2: 250, y2: 100 },
    { trackId: 3, x1: 205, y1: 10, x2: 255, y2: 120 }, // in front of 2, covers it
    { x1: 300, y1: 0, x2: 350, y2: 100 }, // untracked
  ];
  const last = new Map([[1, 500], [3, 100]]);
  const targets = planBodyTargets(people, 2, 1000, 1000, (id) => last.get(id) ?? -Infinity);
  assert.deepEqual(targets.map((t) => t.trackId), [3, 1]);
  assert.deepEqual(targets[1].body, { x: 0, y: 0, width: 100, height: 200 });
  assert.ok(REID_MAX_OCCLUSION < 0.5);
  assert.equal(planBodyTargets(people, 1, 1000, 1000, () => 0, 1).length, 1);
});

test('the shipped re-ID model is the pinned file', () => {
  const bytes = readFileSync(new URL('../../public/models/reid/osnet_ain_x1_0_msmt17.onnx', import.meta.url));
  assert.equal(bytes.length, REID_MODEL.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), REID_MODEL.sha256);
});
