import assert from 'node:assert/strict';
import test from 'node:test';
import { lazyFrameImage, NO_FRAME_IMAGE } from './frame-evidence.ts';

test('nothing is encoded until the image is asked for, then only once', () => {
  let renders = 0;
  const image = lazyFrameImage(() => { renders += 1; return 'data:image/jpeg;base64,a'; }, () => true);
  assert.equal(renders, 0);
  assert.equal(image(), 'data:image/jpeg;base64,a');
  assert.equal(image(), 'data:image/jpeg;base64,a');
  assert.equal(renders, 1);
});

test('once the canvas holds a later frame, an unrendered image is gone, not swapped', () => {
  let cycle = 1;
  let renders = 0;
  const image = lazyFrameImage(() => { renders += 1; return `frame-${cycle}`; }, () => cycle === 1);
  cycle = 2;
  assert.equal(image(), undefined);
  assert.equal(renders, 0);
});

test('an image taken while current survives the canvas moving on', () => {
  let cycle = 1;
  const image = lazyFrameImage(() => `frame-${cycle}`, () => cycle === 1);
  assert.equal(image(), 'frame-1');
  cycle = 2;
  assert.equal(image(), 'frame-1');
});

test('a render that throws reads as no image and is not retried', () => {
  let renders = 0;
  const image = lazyFrameImage(() => { renders += 1; throw new Error('tainted'); }, () => true);
  assert.equal(image(), undefined);
  assert.equal(image(), undefined);
  assert.equal(renders, 1);
  assert.equal(NO_FRAME_IMAGE(), undefined);
});
