import assert from 'node:assert/strict';
import test from 'node:test';
import { hlsCatchUpPosition } from './live-edge-policy.ts';

test('normal HLS holdback is retained even when the buffered end is far ahead', () => {
  assert.equal(hlsCatchUpPosition(100, 102, [[90, 112]]), null);
});
test('a genuinely delayed player catches up to HLS sync, not end minus two seconds', () => {
  assert.equal(hlsCatchUpPosition(80, 100, [[70, 112]]), 100);
});
test('missing playlist timing and an unbuffered sync position cannot cause a seek', () => {
  assert.equal(hlsCatchUpPosition(80, undefined, [[70, 112]]), null);
  assert.equal(hlsCatchUpPosition(80, 100, [[70, 95], [105, 112]]), null);
  assert.equal(hlsCatchUpPosition(80, 112, [[70, 112]]), null);
  assert.equal(hlsCatchUpPosition(80, NaN, [[70, 112]]), null);
});
