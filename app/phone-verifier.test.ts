import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PHONE_VERIFIER_CLASSES,
  PHONE_VERIFIER_MARGIN,
  createPhoneVerifierLifecycle,
  PhoneVerifierCancelledError,
  PhoneVerifierTimeoutError,
  phoneVerifierRegion,
  roundHalfEven,
  verifierRejects,
  verifyPhones,
} from './phone-verifier.ts';
import { normalizeManifest, type ModelManifest } from './vision-base.ts';
import { resolveModelRegistry, validateSessionContract } from '../lib/ai/model-registry.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shipped = () => normalizeManifest(JSON.parse(
  readFileSync(path.join(repositoryRoot, 'public', 'models', 'manifest.json'), 'utf8'),
) as ModelManifest);

test('the shipped verifier entry is a classifier whose class order matches the code', () => {
  const entry = shipped().phoneVerifier;
  assert.equal(entry.task, 'classify');
  assert.deepEqual(entry.classes, [...PHONE_VERIFIER_CLASSES]);
  assert.deepEqual(entry.inputShape, [1, 3, entry.inputSize, entry.inputSize]);
  assert.ok(entry.threshold > 0.5 && entry.threshold < 1, 'only a confident purse/card/bill may drop a phone');
});

test('normalizing the manifest leaves the verifier untouched', () => {
  const manifest = shipped();
  assert.equal(manifest.phoneVerifier.url, '/models/phone-verifier/model.onnx');
  assert.notEqual(manifest.phoneVerifier.url, manifest.phone.url);
});

test('the crop is a square around the box, 1.25x its longer side, like training', () => {
  const region = phoneVerifierRegion({ x1: 100, y1: 200, x2: 140, y2: 280 });
  assert.equal(region.width, 80 * PHONE_VERIFIER_MARGIN);
  assert.equal(region.height, 80 * PHONE_VERIFIER_MARGIN);
  assert.equal(region.x + region.width / 2, 120);
  assert.equal(region.y + region.height / 2, 240);
});

test('crop edges match prepare_phone_verifier.crop() pixel for pixel', () => {
  // Expected (x1, y1, x2, y2) computed by the Python training code: each edge is
  // rounded on its own with round-half-to-even, so a crop can be one pixel taller
  // than wide, and .5 edges go to the even neighbour.
  const golden: Array<[[number, number, number, number], [number, number, number, number]]> = [
    [[0, 0, 10, 10], [-1, -1, 11, 11]],
    [[100, 200, 140, 280], [70, 190, 170, 290]],
    [[0.5, 0.5, 3.5, 2.5], [-2, -2, 6, 6]],
    [[10.25, 7.75, 31.5, 19.25], [8, 0, 34, 27]],
    [[950, 530, 960, 540], [949, 529, 961, 541]],
    [[-5, -5, 2, 3], [-6, -6, 4, 4]],
    [[13, 13, 14, 14], [10, 10, 18, 18]],
  ];
  for (const [[x1, y1, x2, y2], expected] of golden) {
    const region = phoneVerifierRegion({ x1, y1, x2, y2 });
    assert.deepEqual(
      [region.x, region.y, region.x + region.width, region.y + region.height],
      expected,
      `box ${[x1, y1, x2, y2].join(',')}`,
    );
  }
});

test('python rounding sends halves to the even neighbour', () => {
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, -1.5, 2.4, 2.6].map(roundHalfEven), [0, 2, 2, 0, -2, 2, 3]);
});

test('a tiny box still gets a usable crop and may extend past the frame edge', () => {
  const region = phoneVerifierRegion({ x1: 0, y1: 0, x2: 2, y2: 3 });
  assert.equal(region.width, 8);
  assert.ok(region.x < 0 && region.y < 0);
});

test('only a confident purse, card or bill drops the phone box', () => {
  //                      bill  card  other phone purse
  assert.equal(verifierRejects([0.05, 0.10, 0.05, 0.10, 0.70], 0.7), true);
  assert.equal(verifierRejects([0.30, 0.30, 0.00, 0.30, 0.10], 0.7), true, 'confuser mass is pooled');
  assert.equal(verifierRejects([0.00, 0.00, 0.90, 0.10, 0.00], 0.7), false, '"other" is not a reason to drop');
  assert.equal(verifierRejects([0.10, 0.10, 0.10, 0.60, 0.10], 0.7), false);
});

test('a malformed answer never drops a phone', () => {
  assert.equal(verifierRejects([0.9, 0.1], 0.7), false);
  assert.equal(verifierRejects([Number.NaN, 0.9, 0, 0, 0.9], 0.7), false);
  assert.equal(verifierRejects([0.4, 0.4, 0, Number.NaN, 0.2], 0.7), false);
  assert.equal(verifierRejects([0.4, 0.4, Number.POSITIVE_INFINITY, 0, 0.2], 0.7), false);
  assert.equal(verifierRejects([0.4, 0.4, -0.1, 0.1, 0.2], 0.7), false);
  assert.equal(verifierRejects([2, 0, 0, 0, 0], 0.7), false, 'logits are not probabilities');
  assert.equal(verifierRejects([0.4, 0.4, 0.4, 0.4, 0.4], 0.7), false);
  assert.equal(verifierRejects([0, 0, 0, 1, 0], -1), false);
});

test('the registry holds a classifier to a [1, classes] output', () => {
  const availability = resolveModelRegistry(shipped()).models.phoneVerifier;
  assert.equal(availability.task, 'classify');
  const session = { inputNames: ['images'], outputNames: ['output0'] };
  assert.deepEqual(validateSessionContract(availability, session, {
    inputShape: [1, 3, 128, 128], outputDims: [1, 5],
  }), []);
  assert.equal(validateSessionContract(availability, session, {
    inputShape: [1, 3, 128, 128], outputDims: [1, 4],
  })[0]?.field, 'outputClasses');
  assert.equal(validateSessionContract(availability, session, {
    inputShape: [1, 3, 128, 128], outputDims: [1, 9, 336],
  })[0]?.field, 'outputRank');
  assert.equal(validateSessionContract(availability, session, {
    inputShape: [1, 3, 128, 128], outputDims: [2, 5],
  })[0]?.field, 'outputBatch');
});

test('detectors keep the detector contract', () => {
  const availability = resolveModelRegistry(shipped()).models.knife;
  assert.equal(availability.task, 'detect');
});

// Exercise orchestration with CPU-only stubs. Pixel-level Canvas interpolation
// and real ORT proxy behaviour still need their own browser integration checks.
test('verifyPhones caps runs, clears each crop, and uses independent RGB tensors', async (t) => {
  const draws: unknown[][] = [];
  const fills: unknown[][] = [];
  const inputs: Float32Array[] = [];
  class Canvas {
    width: number;
    height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; }
    getContext() {
      return {
        canvas: this, fillStyle: '',
        fillRect: (...args: unknown[]) => fills.push(args),
        drawImage: (...args: unknown[]) => draws.push(args),
        getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4).fill(255) }),
      };
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: Canvas });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'OffscreenCanvas', original);
    else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  });
  type Ort = Parameters<typeof verifyPhones>[0];
  type Session = Parameters<typeof verifyPhones>[1];
  const ort = { Tensor: class {
    constructor(_type: string, data: Float32Array, dims: number[]) {
      assert.deepEqual(dims, [1, 3, 2, 2]);
      inputs.push(data);
    }
  } } as unknown as Ort;
  let runs = 0;
  const session = {
    inputNames: ['images'], outputNames: ['output0'],
    run: async () => {
      runs += 1;
      if (runs === 2) throw new Error('verifier failed');
      return { output0: { data: new Float32Array([0.1, 0.1, 0, 0, 0.8]) } };
    },
  } as unknown as Session;
  const phones = Array.from({ length: 6 }, (_, i) => ({
    x1: i, y1: i, x2: i + 2, y2: i + 3,
    score: 0.8, classId: 67, label: 'cell phone', group: 'phone' as const,
  }));
  const spec = { ...shipped().phoneVerifier, inputSize: 2 };
  const source = {} as CanvasImageSource;
  await assert.rejects(verifyPhones(ort, session, spec, source, phones), /verifier failed/);
  // No partial filtered result escapes the helper on rejection.
  runs = 10;
  const result = await verifyPhones(ort, session, spec, source, phones);
  assert.equal(runs, 14);
  assert.deepEqual(result.kept, phones.slice(4));
  assert.deepEqual(result.rejected.map((item) => item.phone), phones.slice(0, 4));
  assert.equal(fills.length, 6);
  assert.ok(fills.every((args) => JSON.stringify(args) === '[0,0,2,2]'));
  assert.equal(draws.length, 6);
  assert.deepEqual(draws[0], [source, -3, -2, 8, 8, 0, 0, 2, 2]);
  assert.ok(inputs.every((input) => input.length === 12 && input.every((v) => v === 1)));
  assert.equal(new Set(inputs).size, 6, 'a proxy may transfer/detach each previous input');
  assert.deepEqual(await verifyPhones(ort, session, spec, source, []), { kept: [], rejected: [] });
});

function stubCanvas(t: import('node:test').TestContext) {
  class Canvas {
    width: number;
    height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; }
    getContext() {
      return {
        canvas: this, fillStyle: '', fillRect: () => undefined, drawImage: () => undefined,
        getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
      };
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: Canvas });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'OffscreenCanvas', original);
    else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  });
}

const stubOrt = { Tensor: class { constructor() { /* shape checked elsewhere */ } } } as unknown as
  Parameters<typeof verifyPhones>[0];
const twoPhones = [0, 1].map((i) => ({
  x1: 10 * i, y1: 0, x2: 10 * i + 4, y2: 8, score: 0.8, classId: 67, label: 'cell phone', group: 'phone' as const,
}));

test('a stop between two crops issues no further run on the old session', async (t) => {
  stubCanvas(t);
  let runs = 0;
  let current = true;
  const session = {
    inputNames: ['images'], outputNames: ['output0'],
    run: async () => {
      runs += 1;
      current = false; // the operator pressed stop while the first crop ran
      return { output0: { data: new Float32Array([0, 0, 0, 1, 0]) } };
    },
  } as unknown as Parameters<typeof verifyPhones>[1];
  const spec = { ...shipped().phoneVerifier, inputSize: 3 };
  await assert.rejects(
    verifyPhones(stubOrt, session, spec, {} as CanvasImageSource, twoPhones, { isCurrent: () => current }),
    PhoneVerifierCancelledError,
  );
  assert.equal(runs, 1);
});

test('a run that never settles times out and hands back the still-running promise', async (t) => {
  stubCanvas(t);
  const hanging = new Promise<never>(() => undefined);
  const announced: Promise<unknown>[] = [];
  const session = {
    inputNames: ['images'], outputNames: ['output0'], run: () => hanging,
  } as unknown as Parameters<typeof verifyPhones>[1];
  const spec = { ...shipped().phoneVerifier, inputSize: 4 };
  const error = await verifyPhones(stubOrt, session, spec, {} as CanvasImageSource, twoPhones, {
    isCurrent: () => true, onRun: (run) => announced.push(run), timeoutMs: 20,
  }).then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof PhoneVerifierTimeoutError);
  assert.equal(error.pending, hanging, 'the owner must wait on the real run before releasing the session');
  assert.deepEqual(announced, [hanging]);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const tick = () => new Promise((done) => setImmediate(done));
type VerifierSession = Parameters<typeof verifyPhones>[1];

test('lifecycle: stop, then timeout, then the run settles releases the session exactly once', async () => {
  const released: unknown[] = [];
  const life = createPhoneVerifierLifecycle((session) => released.push(session));
  const session = {} as VerifierSession;
  assert.equal(life.adopt(session), true);
  const run = deferred();
  life.track(session, run.promise);
  life.retire(session); // stopCamera
  life.quarantine(); // the same run then times out
  life.retire(session); // and unmount happens too
  await tick();
  assert.deepEqual(released, [], 'never released under a run that is still executing');
  run.resolve();
  await tick();
  assert.deepEqual(released, [session]);
});

test('lifecycle: retiring an idle session releases it at once, and only once', async () => {
  const released: unknown[] = [];
  const life = createPhoneVerifierLifecycle((session) => released.push(session));
  const session = {} as VerifierSession;
  life.adopt(session);
  life.retire(session);
  life.retire(session);
  life.quarantine();
  await tick();
  assert.deepEqual(released, [session]);
});

test('lifecycle: quarantine turns off the session a restart loaded and refuses later loads', async () => {
  const released: unknown[] = [];
  const life = createPhoneVerifierLifecycle((session) => released.push(session));
  const old = {} as VerifierSession;
  const restarted = {} as VerifierSession;
  life.adopt(old);
  const oldRun = deferred();
  life.track(old, oldRun.promise);
  life.retire(old); // stop
  life.adopt(restarted); // restart loaded a new verifier
  assert.equal(life.usable(restarted), true);
  life.quarantine(); // the old run times out
  assert.equal(life.usable(restarted), false, 'no verifier keeps running after quarantine');
  await tick();
  assert.deepEqual(released, [restarted]);
  const inFlightLoad = {} as VerifierSession;
  assert.equal(life.adopt(inFlightLoad), false, 'a load that finishes after quarantine is not published');
  assert.equal(life.isQuarantined(), true);
  oldRun.resolve();
  await tick();
  assert.deepEqual(released, [restarted, old]);
  life.retire(inFlightLoad); // never adopted: the loader frees it, not the lifecycle
  await tick();
  assert.equal(released.length, 2);
});

test('lifecycle: a failing release cannot break teardown', async () => {
  const life = createPhoneVerifierLifecycle(() => { throw new Error('release cũng hỏng'); });
  const session = {} as VerifierSession;
  life.adopt(session);
  assert.doesNotThrow(() => life.retire(session));
});
