import assert from 'node:assert/strict';
import test from 'node:test';
import { competingFaces, faceOutsideBody, faceTrackTransfers, overlappingFaceTracks } from './face-protocol.ts';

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

test('a face also held by a multi-face crop is shared; a far smaller face does not make a crop ambiguous', () => {
  const single = { trackId: 2, embedding: new Float32Array([1]), faceScore: .9, upper: null, lower: null,
    faceRect: { x: 210, y: 80, width: 40, height: 50 } };
  const crowded = { trackId: 1, embedding: null, faceScore: null, upper: null, lower: null, ambiguous: true,
    seenFaces: [{ x: 160, y: 85, width: 40, height: 50 }, { x: 212, y: 82, width: 40, height: 50 }] };
  assert.deepEqual([...overlappingFaceTracks([crowded, single])].sort(), [1, 2]);
  assert.equal(overlappingFaceTracks([{ ...crowded, seenFaces: [{ x: 500, y: 85, width: 40, height: 50 }] }, single]).has(2), false);
  // A photo on the wall behind the person enrolling (a quarter of the size) is ignored; a second person is not.
  assert.equal(competingFaces([{ width: 120 }, { width: 30 }], 60).length, 1);
  assert.equal(competingFaces([{ width: 120 }, { width: 90 }], 60).length, 2);
  assert.equal(competingFaces([{ width: 250 }, { width: 65 }], 60).length, 2);
});

test('a lying person keeps their own face; an upright face below the shoulders is not theirs', () => {
  const lying = { x: 100, y: 300, width: 320, height: 120 };
  assert.equal(faceOutsideBody({ x: 110, y: 360, width: 36, height: 40 }, lying), false);
  const standing = { x: 100, y: 100, width: 120, height: 320 };
  assert.equal(faceOutsideBody({ x: 140, y: 110, width: 40, height: 50 }, standing), false);
  assert.equal(faceOutsideBody({ x: 140, y: 340, width: 40, height: 50 }, standing), true);
});
