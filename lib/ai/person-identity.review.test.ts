/**
 * Independent review of main 6c61bd7 ("Withhold uncertain names during
 * multi-person face scans"), synthetic embeddings only. Each test states the
 * invariant it expects; a failure is a finding, not a flaky test.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { appearanceSignature } from './appearance.ts';
import { PersonIdentityTracker, describeIdentity, type KnownPerson } from './person-identity.ts';

function vec(axis: number, towards = -1, amount = 0): Float32Array {
  const v = new Float32Array(128);
  v[axis] = 1;
  if (towards >= 0) v[towards] = amount;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}
const ana: KnownPerson = { id: 'p-ana', name: 'Ana', embeddings: [vec(0)] };
const binh: KnownPerson = { id: 'p-binh', name: 'Bình', embeddings: [vec(1)] };
const ANA = vec(0, 9, 0.2), BINH = vec(1, 9, 0.2);
const shown = (t: PersonIdentityTracker, id: number) => {
  const identity = t.identityOf(id);
  return identity?.kind === 'known' && !identity.contested ? identity.name : null;
};
function solid(width: number, height: number, top: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...(y < height / 2 ? top : [30, 30, 40]), 255], 4 * (y * width + x));
  return { data, width, height };
}
const red = appearanceSignature(solid(60, 160, [200, 30, 30]), { x1: 0, y1: 0, x2: 60, y2: 160 })!;

function namedPair() {
  const t = new PersonIdentityTracker();
  t.setPeople([ana, binh]);
  t.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, 0);
  t.observePosition(2, { x1: 600, y1: 0, x2: 700, y2: 300 }, 0);
  t.observeFaces([{ trackId: 1, embedding: ANA }, { trackId: 2, embedding: BINH }], 0);
  t.observeFaces([{ trackId: 1, embedding: ANA }, { trackId: 2, embedding: BINH }], 400);
  assert.equal(shown(t, 1), 'Ana');
  assert.equal(shown(t, 2), 'Bình');
  return t;
}

test('R1 two named people sitting side by side keep their names while each face keeps matching', () => {
  const t = namedPair();
  let named = 0, frames = 0;
  // Side by side on a sofa: boxes touch for 20 s, both faces clear in every scan (~1 per s).
  for (let at = 1_000; at <= 21_000; at += 100) {
    t.observePosition(1, { x1: 300, y1: 0, x2: 400, y2: 300 }, at);
    t.observePosition(2, { x1: 340, y1: 0, x2: 440, y2: 300 }, at);
    if (at % 1_000 === 0) t.observeFaces([{ trackId: 1, embedding: ANA }, { trackId: 2, embedding: BINH }], at);
    if (at >= 5_000) { frames += 1; if (shown(t, 1) === 'Ana' && shown(t, 2) === 'Bình') named += 1; }
  }
  assert.ok(named / frames >= 0.5, `both names shown in ${named}/${frames} frames after 4 s of agreeing faces`);
});

test('R2 a face captured before the crossing, delivered late, does not count as fresh evidence after it', () => {
  const t = namedPair();
  // They meet at 1.0 s: both contested.
  t.observePosition(1, { x1: 300, y1: 0, x2: 400, y2: 300 }, 1_000);
  t.observePosition(2, { x1: 320, y1: 0, x2: 420, y2: 300 }, 1_000);
  // A scan captured at 0.9 s (before they met) arrives late.
  t.observeFaces([{ trackId: 2, embedding: BINH }], 900);
  // They separate; one fresh face of Bình on track 2.
  t.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, 2_000);
  t.observePosition(2, { x1: 600, y1: 0, x2: 700, y2: 300 }, 2_000);
  t.observeFaces([{ trackId: 2, embedding: BINH }], 2_100);
  assert.notEqual(shown(t, 2), 'Bình', 'one face after the crossing plus a pre-crossing capture should not lift the hold');
});

test('R3 votes cast while still touching cannot confirm a track the tracker swaps when they part', () => {
  const t = namedPair();
  for (let at = 1_000; at <= 1_800; at += 100) {
    t.observePosition(1, { x1: 300, y1: 0, x2: 400, y2: 300 }, at);
    t.observePosition(2, { x1: 330, y1: 0, x2: 430, y2: 300 }, at);
  }
  // Still touching at 1.2 s: each crop shows its own face.
  t.observeFaces([{ trackId: 1, embedding: ANA }, { trackId: 2, embedding: BINH }], 1_200);
  // ~1.5 s the tracker swaps ids. At 1.7 s track 1's head crop has two faces
  // ('multiple' -> ambiguous, no faceRect), track 2's crop (now on Ana's body)
  // only finds Bình's face, which leans into it.
  t.observeAmbiguousFace(1, 1_700);
  t.observeFaces([{ trackId: 2, embedding: BINH }], 1_700);
  assert.notEqual(shown(t, 2), 'Bình', 'track 2 now follows Ana; two votes straddling the swap named it Bình');
});

test('R4 a carried (continuity) name is not given while a clothing guess already shows the same person', () => {
  const t = new PersonIdentityTracker({ handoffMinSimilarity: 0 });
  t.setPeople([ana, binh]);
  // Ana named by face in a red shirt on track 1.
  for (const at of [0, 400, 800, 1_200]) {
    t.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, at);
    t.observeAppearance(1, red, at, new Set([1]));
    if (at <= 400) t.observeFaces([{ trackId: 1, embedding: ANA }], at);
  }
  assert.equal(shown(t, 1), 'Ana');
  t.retain(new Set(), 1_300); // track 1 lost at (0..100)
  // Track 3 far away, face hidden, red shirt: clothing guess "có thể là Ana".
  for (const at of [1_400, 1_900, 2_500]) {
    t.observePosition(3, { x1: 900, y1: 0, x2: 1_000, y2: 300 }, at);
    t.observeAppearance(3, red, at, new Set([3]));
  }
  const guess = t.identityOf(3);
  // Track 4 appears where Ana vanished.
  t.observePosition(4, { x1: 10, y1: 0, x2: 110, y2: 300 }, 2_600);
  const carried = t.identityOf(4);
  assert.equal(guess?.kind === 'known' && guess.name, 'Ana', 'setup: the clothing guess was made');
  const anaTracks = [t.identityOf(3), carried].filter((i) => i?.kind === 'known' && i.personId === 'p-ana' && describeIdentity(i));
  assert.ok(anaTracks.length <= 1, `Ana is shown on ${anaTracks.length} tracks: ${anaTracks.map((i) => describeIdentity(i)).join(' / ')}`);
});

test('R4b a clothing guess does not reuse a name carried on a track the face scan skipped', () => {
  const t = new PersonIdentityTracker({ handoffMinSimilarity: 0 });
  t.setPeople([ana, binh]);
  for (const at of [0, 400, 800, 1_200]) {
    t.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, at);
    t.observeAppearance(1, red, at, new Set([1]));
    if (at <= 400) t.observeFaces([{ trackId: 1, embedding: ANA }], at);
  }
  t.retain(new Set(), 1_300);
  t.observePosition(4, { x1: 10, y1: 0, x2: 110, y2: 300 }, 1_400); // carries Ana
  { const four = t.identityOf(4); assert.equal(four?.kind === 'known' && four.name, 'Ana', 'setup: continuity'); }
  // Track 3 elsewhere, red shirt; the face scan (max 3 targets) covered track 3 only.
  for (const at of [1_500, 2_000, 2_600]) {
    t.observePosition(4, { x1: 10, y1: 0, x2: 110, y2: 300 }, at);
    t.observePosition(3, { x1: 900, y1: 0, x2: 1_000, y2: 300 }, at);
    t.observeAppearance(3, red, at, new Set([3]));
  }
  const three = t.identityOf(3);
  assert.ok(!(three?.kind === 'known' && three.personId === 'p-ana'), `track 3 also named: ${describeIdentity(three)}`);
});

test('a previously unnamed track can use fresh clothing evidence after it separates', () => {
  const t = new PersonIdentityTracker();
  t.setPeople([ana, binh]);
  for (const at of [0, 400, 800, 1_200]) {
    t.observeAppearance(1, red, at, new Set([1]));
    if (at <= 400) t.observeFace(1, ANA, at);
  }
  t.retain(new Set(), 1_300);
  for (const at of [20_000, 20_400, 21_000, 21_500]) {
    t.observePosition(6, { x1: 900, y1: 0, x2: 1_000, y2: 300 }, at);
    t.observePosition(5, { x1: 850, y1: 0, x2: 950, y2: 300 }, at);
    t.observeAppearance(5, red, at, new Set([5, 6]));
  }
  assert.equal(shown(t, 5), null, 'overlapping body crops do not teach a clothing match');
  for (const at of [22_000, 22_500, 23_000]) {
    t.observePosition(5, { x1: 300, y1: 0, x2: 400, y2: 300 }, at);
    t.observeAppearance(5, red, at, new Set([5]));
  }
  assert.equal(shown(t, 5), null, 'the separation frame did not count as clothing evidence');
  t.observeAppearance(5, red, 23_500, new Set([5]));
  assert.match(describeIdentity(t.identityOf(5)) ?? '', /^có thể là Ana/);
});

test('continuity waits until the returning track is clear of the nearby person', () => {
  const t = namedPair();
  const reappearance = { x1: 0, y1: 0, x2: 100, y2: 300 };
  t.retain(new Set([2]), 1_000);
  t.observePosition(2, { x1: 60, y1: 0, x2: 160, y2: 300 }, 2_000);
  t.observePosition(3, reappearance, 2_000);
  assert.equal(shown(t, 3), null);
  t.observePosition(2, { x1: 600, y1: 0, x2: 700, y2: 300 }, 3_000);
  t.observePosition(3, reappearance, 3_000);
  assert.match(describeIdentity(t.identityOf(3)) ?? '', /^Ana \(theo dõi liên tục/);
});
