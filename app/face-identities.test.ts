import assert from 'node:assert/strict';
import test from 'node:test';
import { FACE_VECTOR_SIZE, normalizeFaceVector } from './face-geometry.ts';
import {
  FACE_MATCH_MAX_AGE_MS, FaceTrackIdentities, associateFaceTracks,
  matchFace, parseFaceProfiles, serializeFaceProfiles, type FaceProfile,
} from './face-identities.ts';
import { currentFaceBehavior } from './face-behaviors.ts';
import { createDecisionState } from '../lib/ai/decision-engine.ts';
import type { Detection } from './vision-base.ts';

const toVector = (...values: number[]) =>
  normalizeFaceVector([...values, ...new Array<number>(FACE_VECTOR_SIZE - values.length).fill(0)])!;
const aliceVector = toVector(1, 0);
const bobVector = toVector(0, 1);
const alice: FaceProfile = { id: '11111111-1111-1111-1111-111111111111', name: 'An', vectors: [aliceVector, aliceVector, aliceVector] };
const bob: FaceProfile = { id: '22222222-2222-2222-2222-222222222222', name: 'Bình', vectors: [bobVector, bobVector, bobVector] };
const left = { trackId: 1, x1: 0, y1: 0, x2: 120, y2: 250 };
const right = { trackId: 2, x1: 160, y1: 0, x2: 280, y2: 250 };
const faceAt = (x: number, vector: readonly number[]) => ({ box: { x1: x, y1: 10, x2: x + 36, y2: 50 }, vector });
const scan = { faceCount: 2, faces: [faceAt(200, bobVector), faceAt(40, aliceVector)] };

test('rejects weak or ambiguous candidates and model-incompatible stored samples', () => {
  assert.equal(matchFace(aliceVector, [alice, bob])?.id, alice.id);
  assert.equal(matchFace(toVector(1, 1), [alice, bob]), null);
  assert.equal(matchFace(toVector(0, 0, 1), [alice, bob]), null);
  const saved = serializeFaceProfiles([alice, bob]);
  assert.deepEqual(parseFaceProfiles(saved), [alice, bob]);
  assert.deepEqual(parseFaceProfiles(saved.replace(/"model":"[^"]+"/, '"model":"old"')), []);
  assert.deepEqual(parseFaceProfiles('broken'), []);
});

test('confirms faces without a body detector and clears old or missing matches', () => {
  const identities = new FaceTrackIdentities();
  const step = (time: number, next = scan) => identities.observe(next, [alice, bob], time)?.map((face) => face.profileId);
  assert.deepEqual(step(100), [null, null]);
  assert.equal(step(100), undefined, 'the same frame cannot confirm a name');
  assert.deepEqual(step(2_650), [bob.id, alice.id], 'face scan cadence can be slower than 2 seconds');
  assert.deepEqual(step(2_700, { faceCount: 1, faces: [scan.faces[0]] }), [bob.id]);
  assert.deepEqual(step(2_800), [bob.id, null], 'the returning face needs a fresh confirmation');
  assert.deepEqual(step(2_801 + FACE_MATCH_MAX_AGE_MS), [null, null]);
});

test('rejects ambiguous face ownership and the same profile matched on two tracks', () => {
  const overlapping = [left, { ...right, x1: 30, x2: 150 }];
  assert.equal(associateFaceTracks([faceAt(40, aliceVector)], overlapping).size, 0);
  const identities = new FaceTrackIdentities();
  const duplicate = { faceCount: 2, faces: [faceAt(40, aliceVector), faceAt(190, aliceVector)] };
  for (const captureTime of [100, 1_000]) {
    assert.deepEqual(identities.observe(duplicate, [alice], captureTime)?.map((face) => face.profileId), [null, null]);
  }
  const crowded = { faceCount: 2, faces: [faceAt(40, aliceVector), faceAt(58, bobVector)] };
  for (const captureTime of [2_000, 2_500]) {
    assert.deepEqual(identities.observe(crowded, [alice, bob], captureTime)?.map((face) => face.profileId), [null, null]);
  }
});

test('only shows object or zone behavior for its owner and keeps the camera trial label', () => {
  const person: Detection = { ...left, group: 'posture', score: 0.9, classId: 0, posture: 'sitting', label: 'Ngồi' };
  const heldPhone = { score: 0.9, association: 'held_candidate' as const, ownerTrackId: right.trackId };
  const decision = createDecisionState();
  assert.equal(currentFaceBehavior(person, person.label, decision, [heldPhone], [], [2]), 'Ngồi');
  assert.equal(currentFaceBehavior(person, 'Nghi chạy · thử', decision, [heldPhone], [], [1]), 'Nghi chạy · thử · Trong vùng giám sát');
  assert.equal(currentFaceBehavior(person, person.label, decision, [{ ...heldPhone, ownerTrackId: 1 }], [], []),
    'Có dấu hiệu cầm điện thoại · Ngồi');
});
