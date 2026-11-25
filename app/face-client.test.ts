import assert from 'node:assert/strict';
import test from 'node:test';
import { planFaceTargets } from './face-client.ts';

const person = (trackId: number, x1 = 100, y1 = 50) => ({ trackId, x1, y1, x2: x1 + 100, y2: y1 + 300 });

test('the longest-unchecked person goes first, unnamed people get a head start, at most three', () => {
  const people = [person(1), person(2), person(3), person(4), person(5)];
  const scanned = new Map([[1, 1000], [2, 900], [3, 5000], [4, 4000], [5, 5000]]);
  const needs = (id: number) => id === 4;
  const order = planFaceTargets(people, 1, 1920, 1080, needs, (id) => scanned.get(id) ?? -Infinity).map((t) => t.trackId);
  assert.deepEqual(order, [2, 1, 4], 'named people unchecked for long are not starved by unnamed ones');
  const fresh = planFaceTargets([...people, person(6)], 1, 1920, 1080, needs, (id) => scanned.get(id) ?? -Infinity).map((t) => t.trackId);
  assert.equal(fresh[0], 6, 'a never-checked person goes first');
  assert.equal(planFaceTargets([{ x1: 0, y1: 0, x2: 50, y2: 90 }], 1, 640, 480, () => true, () => 0).length, 0, 'untracked boxes are skipped');
});

test('regions are scaled to the bitmap, clipped to it, and the head covers the top of the box', () => {
  const [target] = planFaceTargets([person(7, 0, 0)], 2, 400, 700, () => true, () => -Infinity,
    () => Array.from({ length: 33 }, () => [10, 20, 0.9] as const));
  assert.equal(target.head.x, 0);
  assert.equal(target.head.y, 0);
  assert.ok(target.head.height <= 0.6 * 600 + 1 && target.head.height >= 0.5 * 600);
  assert.deepEqual(target.body, { x: 0, y: 0, width: 200, height: 600 });
  assert.deepEqual(target.skeleton![0], [20, 40, 0.9]);
});

test('names are drawn on a copy, with appearance-based names marked as uncertain', async () => {
  const { identityOverlay } = await import('./face-client.ts');
  const boxes = [{ trackId: 1, label: 'Đứng' }, { trackId: 2, label: 'Ngồi' }, { trackId: 3, label: 'Ngồi' }, { label: 'Điện thoại' }];
  const drawn = identityOverlay(boxes, (id) => id === 1
    ? { kind: 'known', personId: 'a', name: 'An', source: 'face', score: 0.6, since: 0, lastEvidenceAt: 0 }
    : id === 2 ? { kind: 'known', personId: 'b', name: 'Bình', source: 'appearance', score: 0.9, since: 0, lastEvidenceAt: 0 }
      : null);
  assert.deepEqual(drawn.map((d) => d.label), ['Đứng · An', 'Ngồi · Bình? (trang phục)', 'Ngồi', 'Điện thoại']);
  assert.equal(boxes[0].label, 'Đứng');
});

/** A Worker stand-in: records messages, lets the test fire 'message'/'error'. */
class FakeWorker {
  static last: FakeWorker | null = null;
  listeners: Record<string, ((event: unknown) => void)[]> = {};
  posted: unknown[] = [];
  terminated = false;
  constructor() { FakeWorker.last = this; }
  addEventListener(type: string, fn: (event: unknown) => void) { (this.listeners[type] ??= []).push(fn); }
  postMessage(message: unknown) { this.posted.push(message); }
  terminate() { this.terminated = true; }
  emit(type: string, event: unknown) { for (const fn of this.listeners[type] ?? []) fn(event); }
}

async function withFakeWorker(run: () => Promise<void>) {
  const saved = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = FakeWorker;
  try { await run(); } finally { (globalThis as { Worker?: unknown }).Worker = saved; }
}

const bitmap = () => ({ close() {} }) as unknown as ImageBitmap;
const settle = <T,>(promise: Promise<T>, ms = 200) => Promise.race([promise, new Promise<'hung'>((r) => setTimeout(() => r('hung'), ms))]);

test('an enrolment waiting for the models is answered when the worker fails to load', async () => {
  await withFakeWorker(async () => {
    const { FaceIdentityClient } = await import('./face-client.ts');
    const client = new FaceIdentityClient(() => 1, () => 0);
    const pending = client.enroll(bitmap());
    FakeWorker.last!.emit('error', { message: 'module failed' });
    const result = await settle(pending);
    assert.notEqual(result, 'hung', 'enrol() must not hang after a worker error');
    assert.equal((result as { embedding: unknown }).embedding, null);
  });
});

test('stopping the camera while the face models load answers a waiting enrolment', async () => {
  await withFakeWorker(async () => {
    const { FaceIdentityClient } = await import('./face-client.ts');
    const client = new FaceIdentityClient(() => 1, () => 0);
    const pending = client.enroll(bitmap());
    client.stop();
    const result = await settle(pending);
    assert.notEqual(result, 'hung', 'enrol() must not hang after stop()');
    assert.equal(FakeWorker.last!.terminated, true);
  });
});
