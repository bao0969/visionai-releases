import assert from 'node:assert/strict';
import test from 'node:test';
import { uniqueTransferables } from './face-protocol.ts';
import { appearanceSignature } from '../lib/ai/appearance.ts';

test('a signature with hidden legs shares one buffer, and is transferred once', () => {
  const width = 40, height = 120;
  const data = new Uint8ClampedArray(width * height * 4).fill(200);
  const skeleton = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
  skeleton[11] = [10, 20, 0.9]; skeleton[12] = [30, 20, 0.9]; skeleton[23] = [12, 70, 0.9]; skeleton[24] = [28, 70, 0.9];
  const signature = appearanceSignature({ data, width, height }, { x1: 0, y1: 0, x2: width, y2: height }, skeleton)!;
  assert.equal(signature.lower, signature.upper, 'legs hidden: the torso stands in for both');
  const embedding = new Float32Array(128);
  const transfer = uniqueTransferables([embedding, signature.upper, signature.lower, null]);
  assert.equal(transfer.length, 2);
  // The duplicate list is what made postMessage reject the message.
  assert.throws(() => structuredClone({ a: signature.upper, b: signature.lower },
    { transfer: [signature.upper.buffer, signature.lower.buffer] }));
  const cloned = structuredClone({ e: embedding, a: signature.upper, b: signature.lower }, { transfer });
  assert.equal(cloned.a.buffer, cloned.b.buffer);
});
