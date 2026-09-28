import assert from 'node:assert/strict';
import test from 'node:test';
import { PoseShadowClient } from './pose-client.ts';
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
  const client = new PoseShadowClient(() => 1, () => now);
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
  const client = new PoseShadowClient(() => 1, () => now);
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
  const client = new PoseShadowClient(() => 1, () => now);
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
  const client = new PoseShadowClient(() => 1, () => now);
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
