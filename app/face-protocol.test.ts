import assert from 'node:assert/strict';
import test from 'node:test';
import { faceTrackTransfers, overlappingFaceTracks } from './face-protocol.ts';

test('one physical face in two overlapping crops cannot vote for either person', () => {
  const at = (trackId: number, x: number) => ({ trackId, embedding: new Float32Array([trackId]),
    faceScore: .9, upper: null, lower: null, faceRect: { x, y: 100, width: 44, height: 55 } });
  assert.deepEqual([...overlappingFaceTracks([at(1, 100), at(2, 104), at(3, 163)])], [1, 2]);
  assert.equal(overlappingFaceTracks([at(1, 100), at(2, 125)]).size, 0);
});

test('a shared torso histogram is transferred once without dropping either person from the frame', () => {
  const torso = new Float32Array([0.5, 0.5]);
  const tracks = [
    { trackId: 31, embedding: new Float32Array([1, 0]), faceScore: 0.9, upper: torso, lower: torso },
    { trackId: 72, embedding: new Float32Array([0, 1]), faceScore: 0.95, upper: null, lower: null },
  ];

  const transfer = faceTrackTransfers(tracks);
  assert.equal(transfer.length, 3);
  const received = structuredClone(tracks, { transfer });

  assert.deepEqual(received.map(({ trackId, embedding }) => [trackId, [...embedding]]), [[31, [1, 0]], [72, [0, 1]]]);
  assert.strictEqual(received[0].lower, received[0].upper);
  assert.deepEqual(Array.from(received[0].upper!), [0.5, 0.5]);
});
