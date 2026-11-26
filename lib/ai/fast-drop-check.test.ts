import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FastDropCheck, mergeFragments, type Box, type ScoredBox } from './fast-drop-check.ts';

/** Written by training/experiments/fall_eviora_20261126/export_fast_drop_fixture.py on the
 * research branch from the Python reference (fastbox_persist_exp.py): public EVIORA-HAR
 * and validation clips with the reference tracker's ids and boxes. Expected is, per track,
 * the earliest confirmation + 2 s that stayed low, or null. */
type Clip = { id: string; t: number[]; people: [number, number[]][][]; detections: number[][][]; expected: Record<string, number | null> };
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/fast-drop-parity.json', import.meta.url), 'utf8')) as { clips: Clip[] };

function firstHints(clip: Clip, check = new FastDropCheck({ maxIntervalS: 1 })): Map<number, number> {
  const first = new Map<number, number>();
  for (const [i, t] of clip.t.entries()) {
    const people = clip.people[i].map(([trackId, box]) => ({ trackId, box: box as unknown as Box }));
    for (const hint of check.push(t, people, clip.detections[i] as unknown as ScoredBox[])) {
      if (!first.has(hint.trackId)) first.set(hint.trackId, hint.t);
    }
  }
  return first;
}

test('the fixture covers falls, kneels, pick-ups and both rates, with and without hints', () => {
  const hinted = fixture.clips.filter((c) => Object.values(c.expected).some((v) => v !== null));
  assert.ok(hinted.length >= 10 && hinted.length < fixture.clips.length);
  for (const part of ['OV', 'FV', 'Kneel', 'PickUp', '@5Hz']) assert.ok(fixture.clips.some((c) => c.id.includes(part)), part);
});

test('TypeScript hints exactly where and when the Python reference does', () => {
  for (const clip of fixture.clips) {
    const got = firstHints(clip);
    for (const [id, want] of Object.entries(clip.expected)) {
      const have = got.get(Number(id)) ?? null;
      if (want === null) assert.equal(have, null, `${clip.id} track ${id}`);
      else assert.ok(have !== null && Math.abs(have - want) <= 1e-6, `${clip.id} track ${id}: ${have} vs ${want}`);
    }
    for (const id of got.keys()) assert.ok(String(id) in clip.expected, `${clip.id} unexpected track ${id}`);
  }
});

const person = (t: number): Box => (t < 1 ? [100, 50, 160, 350] : t < 1.3 ? [80, 200, 230, 350] : [60, 260, 260, 350]);

function synthetic(rate: number, upAgainAt: number | null = null) {
  const check = new FastDropCheck();
  const hints = [];
  for (let i = 0; i <= 6 * rate; i += 1) {
    const t = i / rate;
    const box = upAgainAt !== null && t >= upAgainAt ? [100, 50, 160, 350] as Box : person(t);
    hints.push(...check.push(t, [{ trackId: 7, box }], [[...box, 0.9] as unknown as ScoredBox]));
  }
  return { hints, check };
}

test('a standing person who drops and stays down gets one hint two seconds after confirmation', () => {
  const { hints, check } = synthetic(10);
  assert.equal(check.status(), 'checking');
  assert.equal(hints.length, 1);
  assert.equal(hints[0].trackId, 7);
  assert.ok(Math.abs(hints[0].t - (hints[0].confirmedAt + 2)) < 1e-9 && hints[0].confirmedAt < 1.6);
});

test('getting back up within two seconds gives no hint', () => {
  assert.equal(synthetic(10, 2.5).hints.length, 0);
});

test('samples slower than about 4.5 a second hold the check off', () => {
  const { hints, check } = synthetic(2);
  assert.equal(check.status(), 'too_slow');
  assert.equal(hints.length, 0);
});

test('a camera gap clears the person, so a stall never completes a hint', () => {
  const check = new FastDropCheck();
  const hints = [];
  for (let i = 0; i <= 14; i += 1) hints.push(...check.push(i / 10, [{ trackId: 1, box: person(i / 10) }], []));
  for (let i = 0; i <= 30; i += 1) hints.push(...check.push(3 + i / 10, [{ trackId: 1, box: [60, 260, 260, 350] }], []));
  assert.equal(hints.length, 0);
});

test('fragments: one overlapping box is merged, two make the sample unusable', () => {
  assert.deepEqual(mergeFragments([0, 0, 10, 10], [[5, 5, 20, 30]]), [0, 0, 20, 30]);
  assert.equal(mergeFragments([0, 0, 10, 10], [[5, 5, 20, 30], [2, 0, 8, 4]]), null);
  assert.deepEqual(mergeFragments([0, 0, 10, 10], [[20, 0, 30, 10]]), [0, 0, 10, 10]);
});
