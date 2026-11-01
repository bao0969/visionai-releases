import assert from 'node:assert/strict';
import test from 'node:test';
import { PoseClient } from './pose-client.ts';
import { POSE_VERDICT_MAX_AGE_MS } from '../lib/ai/posture-fusion.ts';
import type { PoseWorkerResponse } from './pose-protocol.ts';

class FakePoseWorker {
  static instances: FakePoseWorker[] = [];
  terminated = false;
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  constructor() { FakePoseWorker.instances.push(this); }
  postMessage() {}
  terminate() { this.terminated = true; }
  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(message: PoseWorkerResponse) {
    for (const listener of this.listeners.get('message') ?? []) {
      if (typeof listener === 'function') listener({ data: message } as MessageEvent);
      else listener.handleEvent({ data: message } as MessageEvent);
    }
  }
}

test('pose worker retries after cooldown and stops after bounded failures', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now);
  try {
    client.start();
    FakePoseWorker.instances[0].emit({ type: 'error', phase: 'init', message: 'first' });
    assert.equal(FakePoseWorker.instances.length, 2);
    assert.equal(FakePoseWorker.instances[0].terminated, true);

    FakePoseWorker.instances[1].emit({ type: 'error', phase: 'init', message: 'second' });
    assert.match(client.describe(), /Chờ thử lại pose 30s/);
    client.start(); // An external start must not bypass the cooldown.
    assert.equal(FakePoseWorker.instances.length, 2);
    now += 29_999;
    t.mock.timers.tick(29_999);
    assert.equal(FakePoseWorker.instances.length, 2);
    now += 1;
    t.mock.timers.tick(1);
    assert.equal(FakePoseWorker.instances.length, 3);
    FakePoseWorker.instances[2].emit({ type: 'error', phase: 'init', message: 'third' });
    assert.match(client.describe(), /Lỗi · third/);
    now += 60_000;
    t.mock.timers.tick(60_000);
    assert.equal(FakePoseWorker.instances.length, 3);
  } finally {
    client.stop();
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('stopping pose during cooldown cancels the delayed restart', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now);
  try {
    client.start();
    FakePoseWorker.instances[0].emit({ type: 'error', phase: 'init', message: 'first' });
    FakePoseWorker.instances[1].emit({ type: 'error', phase: 'init', message: 'second' });
    client.stop();
    now += 60_000;
    t.mock.timers.tick(60_000);
    assert.equal(FakePoseWorker.instances.length, 2);
    assert.match(client.describe(), /Không chạy/);
  } finally {
    client.stop();
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('an init timeout terminates the blocked worker and frees its slot', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now);
  try {
    client.start();
    now += 15_000;
    t.mock.timers.tick(15_000);
    assert.equal(FakePoseWorker.instances[0].terminated, true);
    assert.equal(FakePoseWorker.instances.length, 2);
    assert.match(client.describe(), /timeout 1/);
    FakePoseWorker.instances[1].emit({ type: 'ready', backend: 'cpu', modelBytes: 100 });
    assert.match(client.describe(), /Sẵn sàng/);
  } finally {
    client.stop();
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('a frame bitmap that never resolves cannot hold the pose slot forever', (t) => {
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true, value: () => new Promise<ImageBitmap>(() => {}),
  });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now);
  try {
    client.start();
    FakePoseWorker.instances[0].emit({ type: 'ready', backend: 'cpu', modelBytes: 100 });
    client.offer({} as CanvasImageSource,
      { generation: 1, frameId: 1, captureTime: now, width: 640, height: 480 },
      [{ index: 0, trackId: 1, heuristic: 'unknown',
        box: { x1: 100, y1: 100, x2: 200, y2: 300 },
        crop: { x: 20, y: 70, width: 260, height: 260 } }]);
    now += 1_500;
    t.mock.timers.tick(1_500);
    assert.equal(FakePoseWorker.instances[0].terminated, true);
    assert.equal(FakePoseWorker.instances.length, 2);
    assert.match(client.describe(), /timeout 1/);
  } finally {
    client.stop();
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
    if (originalBitmap) Object.defineProperty(globalThis, 'createImageBitmap', originalBitmap);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  }
});

function standingLandmarks(): Float32Array {
  // BlazePose 33-point layout, frame pixels: shoulders 11/12, hips 23/24,
  // knees 25/26, ankles 27/28. Upright torso, vertical straight legs.
  const points = new Float32Array(33 * 3);
  const set = (index: number, x: number, y: number) => {
    points[index * 3] = x; points[index * 3 + 1] = y; points[index * 3 + 2] = 0.99;
  };
  for (let index = 0; index < 33; index += 1) set(index, 150, 110);
  set(11, 135, 130); set(12, 165, 130);
  set(23, 140, 210); set(24, 160, 210);
  set(25, 140, 280); set(26, 160, 280);
  set(27, 140, 345); set(28, 160, 345);
  return points;
}

test('a fresh pose verdict is served by track id, then expires and is cleared on reset', async (t) => {
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true, value: async () => ({ close() {} }) as unknown as ImageBitmap,
  });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now);
  try {
    client.start();
    const worker = FakePoseWorker.instances[0];
    worker.emit({ type: 'ready', backend: 'cpu', modelBytes: 100 });
    const captureTime = now;
    client.offer({} as CanvasImageSource,
      { generation: 1, frameId: 7, captureTime, width: 640, height: 480 },
      [{ index: 0, trackId: 4, heuristic: 'sitting',
        box: { x1: 110, y1: 95, x2: 190, y2: 360 },
        crop: { x: 0, y: 0, width: 360, height: 360 } }]);
    assert.equal(client.verdictFor(4, now), null, 'nothing before the worker answers');
    now += 200;
    worker.emit({
      type: 'result', generation: 1, frameId: 7, captureTime, latencyMs: 120,
      landmarks: standingLandmarks(), found: new Uint8Array([1]),
    });
    assert.equal(client.verdictFor(4, now)?.verdict.posture, 'standing');
    assert.deepEqual(client.verdictFor(4, now)?.box, { x1: 110, y1: 95, x2: 190, y2: 360 },
      'the box it was measured in travels with the verdict');
    assert.equal(client.verdictFor(5, now), null, 'other tracks have no verdict');
    assert.match(client.describe(), /heuristic Ngồi→pose Đứng 1/);
    assert.equal(client.verdictFor(4, captureTime + POSE_VERDICT_MAX_AGE_MS + 1), null, 'stale verdicts are not served');
    client.resetObservations();
    assert.equal(client.verdictFor(4, now), null, 'a reset forgets track verdicts');
  } finally {
    client.stop();
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
    if (originalBitmap) Object.defineProperty(globalThis, 'createImageBitmap', originalBitmap);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  }
});

for (const action of [false,true]) test(`an over-budget pose run keeps proportional rest (action=${action})`, async (t) => {
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakePoseWorker });
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true, value: async () => ({ close() {} }) as unknown as ImageBitmap,
  });
  FakePoseWorker.instances = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100_000;
  const client = new PoseClient(() => 1, () => now, action ? {
    minIntervalMs:333,actionShadow:{observe(){},resetTracks(){}},
  } : {});
  const target = [{ index: 0, trackId: 4, heuristic: 'sitting' as const,
    box: { x1: 110, y1: 95, x2: 190, y2: 360 }, crop: { x: 0, y: 0, width: 360, height: 360 } }];
  let sent = 0;
  try {
    client.start();
    const worker = FakePoseWorker.instances[0];
    worker.postMessage = () => { sent += 1; };
    worker.emit({ type: 'ready', backend: 'cpu', modelBytes: 100 });
    const offer = (frameId: number) => client.offer({} as CanvasImageSource,
      { generation: 1, frameId, captureTime: now, width: 640, height: 480 }, target);
    offer(1);
    await Promise.resolve(); await Promise.resolve();
    now += 400;
    worker.emit({ type: 'result', generation: 1, frameId: 1, captureTime: now - 400, latencyMs: 400,
      landmarks: standingLandmarks(), found: new Uint8Array([1]) });
    // 400ms over a 300ms budget: rest for 800ms, not five seconds.
    now += action ? 150 : 700;
    offer(2);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(sent, 1, 'still inside the proportional rest');
    now += action ? 60 : 150;
    offer(3);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(sent, 2, 'runs again after the bounded CPU rest');
  } finally {
    client.stop();
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
    if (originalBitmap) Object.defineProperty(globalThis, 'createImageBitmap', originalBitmap);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  }
});
