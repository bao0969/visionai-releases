import assert from 'node:assert/strict';
import test from 'node:test';
import { planFaceTargets } from './face-client.ts';

const person = (trackId: number, x1 = 100, y1 = 50) => ({ trackId, x1, y1, x2: x1 + 100, y2: y1 + 300 });

test('the longest-unchecked person goes first, unnamed people get a head start, at most `max`', () => {
  const people = [person(1), person(2), person(3), person(4), person(5)];
  const scanned = new Map([[1, 1000], [2, 900], [3, 5000], [4, 4000], [5, 5000]]);
  const needs = (id: number) => id === 4;
  const order = planFaceTargets(people, 1, 1920, 1080, needs, (id) => scanned.get(id) ?? -Infinity, undefined, 3).map((t) => t.trackId);
  assert.deepEqual(order, [2, 1, 4], 'named people unchecked for long are not starved by unnamed ones');
  // In a crowd a run looks at up to FACE_MAX_TARGETS (5) faces; bodies are covered by the re-ID worker.
  assert.equal(planFaceTargets(people, 1, 1920, 1080, needs, (id) => scanned.get(id) ?? -Infinity).length, 5);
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
