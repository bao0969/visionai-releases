import assert from 'node:assert/strict';
import test from 'node:test';
import { appearanceSignature, bodyRegions, regionHistogram, SIGNATURE_BINS } from './appearance.ts';
import {
  PersonIdentityTracker, appearanceSimilarity, describeIdentity, matchFace, type AppearanceSignature, type KnownPerson,
} from './person-identity.ts';

/** Unit vector along `axis`, nudged towards `towards` so scores are not all 1 or 0. */
function vec(axis: number, towards = -1, amount = 0): Float32Array {
  const v = new Float32Array(128);
  v[axis] = 1;
  if (towards >= 0) v[towards] = amount;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

const contestedOf = (id: ReturnType<PersonIdentityTracker['identityOf']>) => id?.kind === 'known' && id.contested === true;

const ana: KnownPerson = { id: 'p-ana', name: 'Ana', embeddings: [vec(0), vec(0, 5, 0.2)] };
const binh: KnownPerson = { id: 'p-binh', name: 'Bình', embeddings: [vec(1)] };

function solid(width: number, height: number, top: [number, number, number], bottom: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const c = y < height / 2 ? top : bottom;
    data.set([...c, 255], 4 * (y * width + x));
  }
  return { data, width, height };
}
const box = { x1: 0, y1: 0, x2: 60, y2: 160 };
const redShirt = appearanceSignature(solid(60, 160, [200, 30, 30], [30, 30, 40]), box)!;
const blueShirt = appearanceSignature(solid(60, 160, [30, 40, 200], [30, 30, 40]), box)!;
const whiteShirt = appearanceSignature(solid(60, 160, [235, 235, 235], [30, 30, 40]), box)!;

test('a face match needs to beat the threshold and the runner-up', () => {
  assert.equal(matchFace(vec(0, 7, 0.1), [ana, binh]).personId, 'p-ana');
  const m = matchFace(vec(0, 1, 1), [ana, binh]); // halfway between Ana and Bình
  assert.ok(Math.abs(m.score - m.secondScore) < 0.01);
  assert.equal(matchFace(vec(3), []).personId, null);
});

test('a single matching frame names nobody; two agreeing frames name the person', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observeFace(1, vec(0, 9, 0.3), 0);
  assert.equal(tracker.identityOf(1), null);
  tracker.observeFace(1, vec(0, 9, 0.4), 400);
  const id = tracker.identityOf(1);
  assert.equal(id?.kind, 'known');
  assert.equal(id?.kind === 'known' && id.name, 'Ana');
  assert.equal(id?.kind === 'known' && id.source, 'face');
  assert.match(describeIdentity(id)!, /Ana \(nhận qua khuôn mặt\)/);
});

test('ambiguous faces and a track that switches people name nobody', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  for (let i = 0; i < 4; i++) tracker.observeFace(1, vec(0, 1, 1), i * 300); // equally like both
  assert.equal(tracker.identityOf(1), null);
  tracker.observeFace(2, vec(0), 0);
  tracker.observeFace(2, vec(0), 300);
  assert.equal(tracker.identityOf(2)?.kind, 'known');
  tracker.observeFace(2, vec(1), 600); // now Bình on the same track
  assert.equal(tracker.identityOf(2), null, 'conflicting confident matches withdraw the name');
});

test('a clearly seen unenrolled face becomes a stranger after repeated frames', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  for (let i = 0; i < 2; i++) tracker.observeFace(3, vec(40), i * 300);
  assert.equal(tracker.identityOf(3), null);
  tracker.observeFace(3, vec(40), 900);
  assert.equal(tracker.identityOf(3)?.kind, 'stranger');
  assert.match(describeIdentity(tracker.identityOf(3))!, /Người lạ/);
});

test('clothing seen with a face recognises the person later without a face, but not someone else', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  const active = new Set([1]);
  tracker.observeAppearance(1, redShirt, 0, active);
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  tracker.observeAppearance(1, redShirt, 400, active);
  tracker.observeAppearance(2, blueShirt, 0, new Set([2]));
  tracker.observeFace(2, vec(1), 0);
  tracker.observeFace(2, vec(1), 300);
  tracker.observeAppearance(2, blueShirt, 400, new Set([2]));
  tracker.retain(new Set(), 1_000); // both leave the frame

  // Ana comes back with her back to the camera.
  for (const t of [60_000, 60_500, 61_200]) tracker.observeAppearance(7, redShirt, t, new Set([7]));
  const back = tracker.identityOf(7);
  assert.equal(back?.kind === 'known' && back.name, 'Ana');
  assert.equal(back?.kind === 'known' && back.source, 'appearance');
  assert.match(describeIdentity(back)!, /^có thể là Ana \(giống trang phục/);

  // Someone in a white shirt matches no one well enough.
  for (const t of [60_000, 60_500, 61_200]) tracker.observeAppearance(8, whiteShirt, t, new Set([7, 8]));
  assert.equal(tracker.identityOf(8), null);
});

test('appearance needs several samples over a second, and a person seen elsewhere is not reused', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana]);
  tracker.observeAppearance(1, redShirt, 0, new Set([1]));
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  tracker.observeAppearance(1, redShirt, 400, new Set([1]));
  // Ana is still on screen as track 1; a second red-shirted track is not Ana.
  for (const t of [1_000, 1_500, 2_100]) tracker.observeAppearance(2, redShirt, t, new Set([1, 2]));
  assert.equal(tracker.identityOf(2), null);
  tracker.retain(new Set([2]), 2_200);
  tracker.observeAppearance(2, redShirt, 2_300, new Set([2]));
  assert.equal(tracker.identityOf(2)?.kind, 'known');
  // Clothing memory expires.
  const late = new PersonIdentityTracker({ appearanceTtlMs: 1_000 });
  late.setPeople([ana]);
  late.observeAppearance(1, redShirt, 0, new Set([1]));
  late.observeFace(1, vec(0), 0);
  late.observeFace(1, vec(0), 300);
  late.observeAppearance(1, redShirt, 400, new Set([1]));
  for (const t of [5_000, 5_500, 6_100]) late.observeAppearance(9, redShirt, t, new Set([9]));
  assert.equal(late.identityOf(9), null);
});

test('removing a person withdraws their name and their clothing memory', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana]);
  tracker.observeAppearance(1, redShirt, 0, new Set([1]));
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  assert.equal(tracker.identityOf(1)?.kind, 'known');
  tracker.setPeople([]);
  assert.equal(tracker.identityOf(1), null);
  for (const t of [1_000, 1_500, 2_100]) tracker.observeAppearance(5, redShirt, t, new Set([5]));
  assert.equal(tracker.identityOf(5), null);
});

test('histograms separate colours, keep greys apart and follow the skeleton when it is visible', () => {
  assert.equal(redShirt.upper.length, SIGNATURE_BINS);
  assert.ok(appearanceSimilarity(redShirt, redShirt) > 0.999);
  assert.ok(appearanceSimilarity(redShirt, blueShirt) < 0.5);
  const black = regionHistogram(solid(20, 20, [10, 10, 10], [10, 10, 10]), { x1: 0, y1: 0, x2: 20, y2: 20 })!;
  const white = regionHistogram(solid(20, 20, [250, 250, 250], [250, 250, 250]), { x1: 0, y1: 0, x2: 20, y2: 20 })!;
  assert.equal(black.reduce((s, v, i) => s + Math.sqrt(v * white[i]), 0), 0);
  assert.equal(regionHistogram(solid(4, 4, [1, 1, 1], [1, 1, 1]), { x1: 0, y1: 0, x2: 4, y2: 4 }), null);
  const skeleton = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
  skeleton[11] = [20, 40, 0.9]; skeleton[12] = [40, 40, 0.9]; skeleton[23] = [22, 90, 0.9]; skeleton[24] = [38, 90, 0.9];
  skeleton[27] = [22, 150, 0.9]; skeleton[28] = [38, 150, 0.9];
  const regions = bodyRegions(box, skeleton);
  assert.equal(regions.source, 'pose');
  assert.ok(regions.upper.y1 >= 40 && regions.upper.y2 <= 90 && regions.lower.y1 >= 90);
  assert.equal(bodyRegions(box, null).source, 'box');
  assert.equal(appearanceSignature(solid(10, 20, [1, 1, 1], [1, 1, 1]), { x1: 0, y1: 0, x2: 10, y2: 20 }), null);
  void ({} as AppearanceSignature);
});

test('a named person who vanishes for a moment keeps their name when a new track appears at the same place', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  const box = { x1: 100, y1: 50, x2: 160, y2: 230 };
  tracker.observePosition(1, box, 0);
  tracker.observeAppearance(1, redShirt, 0, new Set([1]));
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  tracker.observePosition(1, box, 900);
  tracker.retain(new Set(), 3_000); // occluded; the tracker drops #1

  // New id, 4 s later, a little to the right, back to the camera.
  tracker.observeAppearance(2, redShirt, 4_000, new Set([2]));
  tracker.observePosition(2, { x1: 140, y1: 55, x2: 200, y2: 235 }, 4_000);
  const carried = tracker.identityOf(2);
  assert.equal(carried?.kind === 'known' && carried.source, 'continuity');
  assert.match(describeIdentity(carried)!, /Ana \(theo dõi liên tục/);

  // Too late, too far, or different clothes: nobody is named.
  const late = new PersonIdentityTracker();
  late.setPeople([ana]);
  late.observePosition(1, box, 0); late.observeFace(1, vec(0), 0); late.observeFace(1, vec(0), 300);
  late.retain(new Set(), 1_000);
  late.observePosition(5, box, 20_000);
  assert.equal(late.identityOf(5), null, 'after the handoff window');
  const far = new PersonIdentityTracker();
  far.setPeople([ana]);
  far.observePosition(1, box, 0); far.observeFace(1, vec(0), 0); far.observeFace(1, vec(0), 300);
  far.retain(new Set(), 1_000);
  far.observePosition(6, { x1: 900, y1: 50, x2: 960, y2: 230 }, 2_000);
  assert.equal(far.identityOf(6), null, 'somewhere else in the frame');
  const other = new PersonIdentityTracker();
  other.setPeople([ana]);
  other.observeAppearance(1, redShirt, 0, new Set([1]));
  other.observePosition(1, box, 0); other.observeFace(1, vec(0), 0); other.observeFace(1, vec(0), 300);
  other.retain(new Set(), 1_000);
  other.observeAppearance(7, blueShirt, 1_500, new Set([7]));
  other.observePosition(7, box, 1_500);
  assert.equal(other.identityOf(7), null, 'different clothes at the same spot');
});

test('a tracker reset hands names on, and a face of someone else overrides a carried name', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  const box = { x1: 100, y1: 50, x2: 160, y2: 230 };
  tracker.observePosition(1, box, 0); tracker.observeFace(1, vec(0), 0); tracker.observeFace(1, vec(0), 300);
  tracker.resetTracks();
  tracker.observePosition(1, box, 500);
  const carried = tracker.identityOf(1);
  assert.equal(carried?.kind === 'known' && carried.source, 'continuity');
  tracker.observeFace(1, vec(1), 600);
  tracker.observeFace(1, vec(1), 900);
  const now = tracker.identityOf(1);
  assert.equal(now?.kind === 'known' && now.name, 'Bình');
  assert.equal(now?.kind === 'known' && now.source, 'face');
});

test('two named people passing close are both hedged until each face is seen again', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, 0);
  tracker.observePosition(2, { x1: 400, y1: 0, x2: 500, y2: 300 }, 0);
  for (const t of [0, 300]) { tracker.observeFace(1, vec(0), t); tracker.observeFace(2, vec(1), t); }
  assert.equal(contestedOf(tracker.identityOf(1)), false);
  // They walk past each other.
  tracker.observePosition(1, { x1: 180, y1: 0, x2: 280, y2: 300 }, 1_000);
  tracker.observePosition(2, { x1: 220, y1: 0, x2: 320, y2: 300 }, 1_000);
  const a = tracker.identityOf(1), b = tracker.identityOf(2);
  assert.equal(contestedOf(a), true);
  assert.equal(contestedOf(b), true);
  assert.equal(describeIdentity(a), null, 'uncertain names are omitted from event text');
  // Apart again; Ana's face confirms her track, Bình's is still hedged.
  tracker.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, 2_000);
  tracker.observePosition(2, { x1: 400, y1: 0, x2: 500, y2: 300 }, 2_000);
  tracker.observeFace(1, vec(0), 2_100);
  assert.equal(contestedOf(tracker.identityOf(1)), true, 'one fresh face is not enough');
  tracker.observeFace(1, vec(0), 2_400);
  tracker.observePosition(1, { x1: 0, y1: 0, x2: 100, y2: 300 }, 2_500);
  assert.equal(contestedOf(tracker.identityOf(1)), false);
  const still = tracker.identityOf(2);
  assert.equal(contestedOf(still), true);
  tracker.observePosition(2, { x1: 400, y1: 0, x2: 500, y2: 300 }, 8_000);
  assert.equal(contestedOf(tracker.identityOf(2)), true, 'time cannot confirm the identity');
  tracker.retain(new Set([1]), 8_100);
  tracker.observePosition(3, { x1: 400, y1: 0, x2: 500, y2: 300 }, 8_200);
  assert.equal(tracker.identityOf(3), null, 'a contested name is never passed to a new track');
});

test('duplicate profile claims in one scan clear names and require two new exclusive votes', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observeFace(3, vec(0), 100);
  tracker.observeFace(3, vec(0), 200);
  assert.equal(tracker.identityOf(3)?.kind, 'known');
  const duplicates = [{ trackId: 2, embedding: vec(0) }, { trackId: 1, embedding: vec(0) }];
  for (const at of [300, 600]) {
    assert.deepEqual([...tracker.observeFaces(duplicates, at)].sort(), at === 300 ? [1, 2, 3] : [1, 2]);
    assert.deepEqual(tracker.identities(), []);
  }
  const clean = [{ trackId: 2, embedding: vec(1) }, { trackId: 1, embedding: vec(0) }];
  tracker.observeFaces(clean, 900);
  tracker.observeFaces(clean, 900);
  assert.deepEqual(tracker.identities(), [], 'identical capture time is one observation');
  tracker.observeFaces(clean, 850);
  assert.deepEqual(tracker.identities(), [], 'late results cannot confirm a name');
  tracker.observeFaces(clean, 1200);
  assert.deepEqual(tracker.identities().map(([id, entry]) => [id, entry.kind === 'known' ? entry.name : null]).sort(),
    [[1, 'Ana'], [2, 'Bình']]);
});

test('a marginal face cannot renew a prior name and an unknown passer-by can contest a known track', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observePosition(1, box, 0);
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  tracker.observePosition(2, { ...box, x1: 15, x2: 75 }, 350);
  tracker.observePosition(1, box, 350);
  assert.equal(contestedOf(tracker.identityOf(1)), true);
  tracker.observeFace(1, vec(0, 1, 1), 700);
  assert.equal(describeIdentity(tracker.identityOf(1)), null);
  assert.equal(tracker.identityOf(1)?.lastEvidenceAt, 300);
  tracker.observeFace(1, vec(0), 1000);
  assert.equal(describeIdentity(tracker.identityOf(1)), null);
  tracker.observeFace(1, vec(0), 1300);
  assert.match(describeIdentity(tracker.identityOf(1))!, /Ana/);
  tracker.observeAmbiguousFace(1, 1500);
  assert.equal(describeIdentity(tracker.identityOf(1)), null);
});

test('a clear claim cannot coexist with the same name on a track skipped by the scanner', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana]);
  for (const time of [100, 200]) tracker.observeFace(1, vec(0), time);
  for (const time of [300, 400]) tracker.observeFace(2, vec(0), time);
  assert.deepEqual(tracker.identities(), []);
  for (const time of [500, 600]) tracker.observeFace(2, vec(0), time);
  assert.equal(tracker.identityOf(1), null);
  assert.match(describeIdentity(tracker.identityOf(2))!, /Ana/);
});

test('clothing cannot restore a name after conflicting face claims', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana]);
  tracker.observeAppearance(3, redShirt, 0, new Set([3]));
  tracker.observeFace(3, vec(0), 100);
  tracker.observeFace(3, vec(0), 200);
  tracker.retain(new Set<number>(), 300);
  const samples = [{ trackId: 1, embedding: vec(0) }, { trackId: 2, embedding: vec(0) }];
  tracker.observeFaces(samples, 400);
  for (const time of [500, 850, 1200, 1600, 1950]) {
    tracker.observeAppearance(1, redShirt, time, new Set([1, 2]));
  }
  assert.equal(tracker.identityOf(1), null);
  for (const time of [2000, 2200]) tracker.observeFace(1, vec(0), time);
  assert.match(describeIdentity(tracker.identityOf(1))!, /Ana/);
});

test('a face-named track whose clothes suddenly change is hedged (the tracker may now follow someone else)', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana]);
  tracker.observePosition(1, { x1: 0, y1: 0, x2: 60, y2: 160 }, 0);
  tracker.observeAppearance(1, redShirt, 0, new Set([1]));
  tracker.observeFace(1, vec(0), 100);
  tracker.observeFace(1, vec(0), 400);
  tracker.observeAppearance(1, redShirt, 500, new Set([1]));
  assert.equal(contestedOf(tracker.identityOf(1)), false);
  tracker.observeAppearance(1, blueShirt, 900, new Set([1]));
  tracker.observePosition(1, { x1: 0, y1: 0, x2: 60, y2: 160 }, 900);
  assert.equal(contestedOf(tracker.identityOf(1)), true);
});

test('a clear face of someone else on a named track is enough, with one more, to rename it', () => {
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observeFace(1, vec(0), 0);
  tracker.observeFace(1, vec(0), 300);
  const before = tracker.identityOf(1);
  assert.equal(before?.kind === 'known' && before.name, 'Ana');
  tracker.observeFace(1, vec(1), 1_000); // the tracker now follows Bình
  assert.equal(tracker.identityOf(1), null, 'withdrawn at the first clear conflicting face');
  tracker.observeFace(1, vec(1), 1_700);
  const now = tracker.identityOf(1);
  assert.equal(now?.kind === 'known' && now.name, 'Bình', 'renamed without waiting for the old votes to expire');
});

test('several weak views of a face add up: the quality-weighted template names a person no single frame would', () => {
  // Each frame alone scores 0.30 against Ana (below 0.34); their noise points
  // different ways, so the template of two frames scores about 0.41.
  const noisy = (axis: number) => {
    const v = new Float32Array(128);
    v[0] = 0.30;
    v[axis] = Math.sqrt(1 - 0.30 * 0.30);
    return v;
  };
  const tracker = new PersonIdentityTracker();
  tracker.setPeople([ana, binh]);
  tracker.observeFaces([{ trackId: 1, embedding: noisy(20), quality: 20 }], 0);
  tracker.observeFaces([{ trackId: 1, embedding: noisy(21), quality: 20 }], 400);
  tracker.observeFaces([{ trackId: 1, embedding: noisy(22), quality: 20 }], 800);
  const id = tracker.identityOf(1);
  assert.equal(id?.kind === 'known' && id.name, 'Ana');
});

test('faces below the quality floor are ignored: no vote for anyone, no doubt about a name', () => {
  const tracker = new PersonIdentityTracker({ faceQualityMin: 15 });
  tracker.setPeople([ana, binh]);
  tracker.observeFaces([{ trackId: 1, embedding: vec(0), quality: 30 }], 0);
  tracker.observeFaces([{ trackId: 1, embedding: vec(0), quality: 30 }], 400);
  assert.equal(tracker.identityOf(1)?.kind === 'known' && tracker.identityOf(1)!.kind, 'known');
  tracker.observeFaces([{ trackId: 1, embedding: vec(1), quality: 5 }], 800); // blurred, looks like Bình
  const id = tracker.identityOf(1);
  assert.equal(id?.kind === 'known' && id.name, 'Ana', 'a low-quality face cannot overturn a name');
  assert.equal(id?.kind === 'known' && id.contested, undefined);

  const fresh = new PersonIdentityTracker({ faceQualityMin: 15 });
  fresh.setPeople([ana, binh]);
  for (const at of [0, 400, 800]) fresh.observeFaces([{ trackId: 2, embedding: vec(1), quality: 5 }], at);
  assert.equal(fresh.identityOf(2), null, 'low-quality faces name nobody');
});
