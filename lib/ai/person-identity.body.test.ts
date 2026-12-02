import assert from 'node:assert/strict';
import test from 'node:test';
import { PersonIdentityTracker, describeIdentity, isRecognised, type KnownPerson } from './person-identity.ts';

/** Unit 128-d face vector along `axis`. */
function face(axis: number): Float32Array {
  const v = new Float32Array(128);
  v[axis] = 1;
  return v;
}

/** Unit 512-d body vector along `axis`, nudged towards `towards`. */
function body(axis: number, towards = -1, amount = 0): Float32Array {
  const v = new Float32Array(512);
  v[axis] = 1;
  if (towards >= 0) v[towards] = amount;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

const HOUR = 60 * 60 * 1000;
type Id = ReturnType<PersonIdentityTracker['identityOf']>;
const known = (id: Id) => (id?.kind === 'known' ? id : null);
const ana: KnownPerson = { id: 'p-ana', name: 'Ana', embeddings: [face(0)] };
const binh: KnownPerson = { id: 'p-binh', name: 'Bình', embeddings: [face(1)] };
const left = { x1: 0, y1: 0, x2: 60, y2: 160 };
const right = { x1: 400, y1: 0, x2: 460, y2: 160 };
const overlapping = { x1: 30, y1: 0, x2: 90, y2: 160 };

function tracker(clock = () => 1_000 * HOUR) {
  const t = new PersonIdentityTracker({}, clock);
  t.setBodyAvailable(true);
  return t;
}

/** Track `id` named by face as `person`, with a body sample before and after. */
function nameByFace(t: PersonIdentityTracker, id: number, faceVector: Float32Array, bodyVector: Float32Array, box: typeof left, start: number) {
  const active = new Set([id]);
  t.observePosition(id, box, start);
  t.observeBody(id, bodyVector, start, active);
  t.observeFace(id, faceVector, start + 100);
  t.observeBody(id, bodyVector, start + 200, active);
  t.observeFace(id, faceVector, start + 400);
  t.observeBody(id, bodyVector, start + 600, active);
}

test('a face-named person is recognised later by body alone, after several samples', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  assert.equal(known(t.identityOf(1))?.source, 'face');
  t.retain(new Set(), 20_000); // gone, and past the continuity window
  const active = new Set([2]);
  t.observePosition(2, right, 30_000);
  t.observeBody(2, body(0, 7, 0.1), 30_000, active);
  t.observeBody(2, body(0, 8, 0.1), 30_500, active);
  assert.equal(t.identityOf(2), null, 'two samples are not enough');
  t.observeBody(2, body(0, 9, 0.1), 31_100, active);
  const id = t.identityOf(2);
  assert.equal(known(id)?.source, 'body');
  assert.equal(known(id)?.name, 'Ana');
  assert.match(describeIdentity(id)!, /Ana \(nhận qua dáng người/);
  assert.ok(isRecognised(id));
});

test('enrolment body samples name a person the same day, not after their 12 h', () => {
  let now = 1_000 * HOUR;
  const enrolled: KnownPerson = { ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now - HOUR }] };
  const t = tracker(() => now);
  t.setPeople([enrolled, binh]);
  const active = new Set([1]);
  t.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000]) t.observeBody(1, body(3, 4, 0.1), at, active);
  assert.equal(known(t.identityOf(1))?.source, 'body');

  now += 12 * HOUR;
  const later = tracker(() => now);
  later.setPeople([enrolled, binh]);
  later.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000]) later.observeBody(1, body(3, 4, 0.1), at, active);
  assert.equal(later.identityOf(1), null);
});

test('two enrolled people with near-identical bodies: nobody is named by body', () => {
  const now = 1_000 * HOUR;
  const t = tracker(() => now);
  t.setPeople([
    { ...ana, bodyEmbeddings: [{ embedding: body(5), capturedAt: now }] },
    { ...binh, bodyEmbeddings: [{ embedding: body(5, 6, 0.1), capturedAt: now }] },
  ]);
  const active = new Set([1]);
  t.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000, 1_500]) t.observeBody(1, body(5, 6, 0.05), at, active);
  assert.equal(t.identityOf(1), null);
});

test('a body match never takes a name that a face holds on another live track', () => {
  const now = 1_000 * HOUR;
  const t = tracker(() => now);
  t.setPeople([{ ...ana, bodyEmbeddings: [{ embedding: body(0), capturedAt: now }] }, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  const active = new Set([1, 2]);
  t.observePosition(1, left, 900);
  t.observePosition(2, right, 900);
  for (const at of [900, 1_400, 2_000]) t.observeBody(2, body(0, 3, 0.05), at, active);
  assert.equal(t.identityOf(2), null);
  assert.equal(known(t.identityOf(1))?.name, 'Ana');
});

test('people who touch keep their names when their next clean crops look like themselves', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  t.observePosition(2, right, 0);
  nameByFace(t, 2, face(1), body(1), right, 0);
  t.observePosition(1, left, 1_000);
  t.observePosition(2, overlapping, 1_000); // contact: the box tracker could swap ids here
  assert.equal(known(t.identityOf(1))?.contested, undefined, 'name kept during contact');
  t.observePosition(2, right, 1_500);
  const active = new Set([1, 2]);
  t.observeBody(1, body(0, 9, 0.1), 1_600, active);
  t.observeBody(2, body(1, 9, 0.1), 1_600, active);
  assert.equal(known(t.identityOf(1))?.name, 'Ana');
  assert.equal(known(t.identityOf(2))?.name, 'Bình');
  assert.ok(isRecognised(t.identityOf(1)) && isRecognised(t.identityOf(2)));
});

test('ids swapped during a contact: the names are withdrawn, not carried to the wrong people', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  t.observePosition(2, right, 0);
  nameByFace(t, 2, face(1), body(1), right, 0);
  t.observePosition(1, left, 1_000);
  t.observePosition(2, overlapping, 1_000);
  t.observePosition(2, right, 1_500);
  const active = new Set([1, 2]);
  t.observeBody(1, body(1), 1_600, active); // track 1 now follows Bình
  t.observeBody(2, body(0), 1_600, active); // track 2 now follows Ana
  assert.equal(t.identityOf(1), null);
  assert.equal(t.identityOf(2), null);
});

test('a contact with no clean crop afterwards falls back to holding faces', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  t.observePosition(2, right, 0);
  nameByFace(t, 2, face(1), body(1), right, 0);
  t.observePosition(1, left, 1_000);
  t.observePosition(2, overlapping, 1_000);
  t.observePosition(1, left, 6_000);
  assert.equal(known(t.identityOf(1))?.contested, true);
  assert.equal(isRecognised(t.identityOf(1)), false);
});

test('occluded crops teach nothing, and without the model observeBody does nothing', () => {
  const now = 1_000 * HOUR;
  const enrolled: KnownPerson = { ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now }] };
  const t = tracker(() => now);
  t.setPeople([enrolled, binh]);
  const active = new Set([1]);
  t.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000, 1_500]) t.observeBody(1, body(3), at, active, true);
  assert.equal(t.identityOf(1), null);

  const off = new PersonIdentityTracker({}, () => now);
  off.setPeople([enrolled, binh]);
  off.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000, 1_500]) off.observeBody(1, body(3), at, active);
  assert.equal(off.identityOf(1), null);
  assert.equal(off.bodyEnabled, false);
});

test('a body name follows the evidence: lost when the crops stop matching', () => {
  const now = 1_000 * HOUR;
  const t = tracker(() => now);
  t.setPeople([{ ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now }] }, binh]);
  const active = new Set([1]);
  t.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000]) t.observeBody(1, body(3), at, active);
  assert.equal(known(t.identityOf(1))?.source, 'body');
  t.observeBody(1, body(20), 1_500, active);
  t.observeBody(1, body(21), 2_000, active);
  assert.equal(isRecognised(t.identityOf(1)), false);
});

test('removing a person drops their body memory and names', () => {
  const now = 1_000 * HOUR;
  const t = tracker(() => now);
  t.setPeople([{ ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now }] }, binh]);
  const active = new Set([1]);
  t.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000]) t.observeBody(1, body(3), at, active);
  t.setPeople([binh]);
  assert.equal(t.identityOf(1), null);
});

test('isRecognised: clothing-colour guesses and names under review are not recognitions', () => {
  assert.equal(isRecognised(null), false);
  assert.equal(isRecognised({ kind: 'stranger', since: 0, lastEvidenceAt: 0 }), false);
  const base = { kind: 'known' as const, personId: 'p', name: 'P', score: 0.9, since: 0, lastEvidenceAt: 0 };
  assert.equal(isRecognised({ ...base, source: 'appearance' }), false);
  assert.equal(isRecognised({ ...base, source: 'face', contested: true }), false);
  assert.equal(isRecognised({ ...base, source: 'face' }), true);
  assert.equal(isRecognised({ ...base, source: 'continuity' }), true);
  assert.equal(isRecognised({ ...base, source: 'body' }), true);
});

test('an unclear face in a crowd does not unsettle a name the body still confirms; a clear other face does', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  const active = new Set([1]);
  t.observeBody(1, body(0, 5, 0.05), 800, active);
  const unclear = face(0).map((x, i) => (i === 0 ? 0.3 : i === 9 ? Math.sqrt(1 - 0.09) : x)); // 0.30: neither Ana nor a stranger
  t.observeFace(1, unclear, 900);
  assert.equal(known(t.identityOf(1))?.contested, undefined);
  assert.equal(known(t.identityOf(1))?.name, 'Ana');
  t.observeFace(1, face(1), 1_200); // clearly Bình
  assert.equal(t.identityOf(1), null);

  const noBody = new PersonIdentityTracker();
  noBody.setPeople([ana, binh]);
  noBody.observeFace(1, face(0), 0);
  noBody.observeFace(1, face(0), 400);
  noBody.observeFace(1, unclear, 900);
  assert.equal(known(noBody.identityOf(1))?.contested, true, 'without body evidence the old rule holds');
});

/** cos(neighbour, body(0)) = 0.65: unlike enough to be someone else, too alike for a swap strike. */
const neighbour = body(1, 0, 0.855);

test('a face-named track that drifts onto a neighbour does not teach the gallery the neighbour', () => {
  const t = tracker();
  t.setPeople([ana, binh]);
  nameByFace(t, 1, face(0), body(0), left, 0);
  const active = new Set([1]);
  for (const at of [800, 1_200, 1_600, 2_000]) t.observeBody(1, neighbour, at, active);
  t.retain(new Set(), 20_000);
  const later = new Set([2]);
  t.observePosition(2, right, 30_000);
  for (const at of [30_000, 30_500, 31_100, 31_700]) t.observeBody(2, neighbour, at, later);
  assert.equal(t.identityOf(2), null);
});

test('with the re-ID model, a name is carried to a new track only on body evidence', () => {
  const run = (newcomer: Float32Array) => {
    const t = tracker();
    t.setPeople([ana, binh]);
    nameByFace(t, 1, face(0), body(0), left, 0);
    t.retain(new Set(), 1_000); // vanished at `left`
    const active = new Set([2]);
    t.observePosition(2, overlapping, 1_500);
    const before = t.identityOf(2);
    t.observeBody(2, newcomer, 1_600, active);
    t.observeBody(2, newcomer, 1_900, active);
    t.observePosition(2, overlapping, 2_000);
    return { before, after: t.identityOf(2) };
  };
  const stranger = run(neighbour);
  assert.equal(stranger.before, null, 'no name before any crop');
  assert.equal(stranger.after, null, 'a neighbour in similar clothes does not inherit the name');
  const same = run(body(0, 7, 0.1));
  assert.equal(known(same.after)?.source, 'continuity');
  assert.equal(known(same.after)?.name, 'Ana');
});

test('two people on screen who both look like the enrolled body: neither is named by body', () => {
  const now = 1_000 * HOUR;
  const t = tracker(() => now);
  t.setPeople([{ ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now }] }, binh]);
  const both = new Set([1, 2]);
  t.observePosition(1, left, 0);
  t.observePosition(2, right, 0);
  for (const at of [0, 500, 1_000, 1_500]) {
    t.observeBody(1, body(3, 4, 0.2), at, both);
    t.observeBody(2, body(3, 5, 0.22), at, both);
  }
  assert.equal(t.identityOf(1), null);
  assert.equal(t.identityOf(2), null);

  const alone = tracker(() => now);
  alone.setPeople([{ ...ana, bodyEmbeddings: [{ embedding: body(3), capturedAt: now }] }, binh]);
  alone.observePosition(1, left, 0);
  for (const at of [0, 500, 1_000]) alone.observeBody(1, body(3, 4, 0.2), at, new Set([1]));
  assert.equal(known(alone.identityOf(1))?.source, 'body');
});
