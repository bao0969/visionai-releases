import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OutOfSightCheck, type Box, type DetectorBox, type OutOfSightOptions } from './out-of-sight-check.ts';

/** Written by training/experiments/fall_occlusion_20261126/export_check_fixture.py from the
 * Python reference (lost_track.OutOfSight): held-out occluded clips at 10 Hz with a
 * single-person track and detector boxes, under the default options and a permissive
 * setting, plus three cases reported on b5f6996 (camera gap, seated person, back on the
 * first sample after the deadline). */
type Clip = { id: string; width: number; t: number[]; track: (number[] | null)[]; boxes: number[][][]; expected: Record<string, number | null> };
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/out-of-sight-parity.json', import.meta.url), 'utf8')) as {
  settings: Record<string, Record<string, unknown>>; clips: Clip[];
};
const toTs = (py: Record<string, unknown>): Partial<OutOfSightOptions> => ({
  ...(py.standing !== undefined ? { standing: py.standing as OutOfSightOptions['standing'] } : {}),
  ...(py.min_drop_share !== undefined ? { minDropShare: py.min_drop_share as number } : {}),
});

function run(clip: Clip, options: Partial<OutOfSightOptions>): number | null {
  const check = new OutOfSightCheck(clip.width, options);
  for (const [i, t] of clip.t.entries()) {
    const track = clip.track[i] ? (clip.track[i]!.slice(0, 4) as unknown as Box) : null;
    const due = check.push(t, track, clip.boxes[i].map((b) => b as unknown as DetectorBox));
    if (due !== null) return due;
  }
  return null;
}

test('the fixture has prompts in both settings and the three reported cases', () => {
  for (const name of Object.keys(fixture.settings)) assert.ok(fixture.clips.some((c) => c.expected[name] !== null), name);
  for (const id of ['camera gap', 'seated then gone', 'back after the deadline']) assert.ok(fixture.clips.some((c) => c.id === id), id);
});

test('TypeScript prompts exactly when the Python reference prompts, in every setting', () => {
  for (const [name, py] of Object.entries(fixture.settings)) {
    for (const clip of fixture.clips) {
      const got = run(clip, toTs(py));
      const want = clip.expected[name];
      if (want === null) assert.equal(got, null, `${name} ${clip.id}`);
      else assert.ok(got !== null && Math.abs(got - want) <= 1e-9, `${name} ${clip.id}: ${got} vs ${want}`);
    }
  }
});

test('a camera stall, a seated person and a return after the deadline do not prompt by default', () => {
  for (const id of ['camera gap', 'seated then gone', 'back after the deadline']) {
    assert.equal(run(fixture.clips.find((c) => c.id === id)!, {}), null, id);
  }
});

test('a standing person who drops and vanishes in the middle prompts; leaving at the edge does not', () => {
  const at = (t: number, x0: number): Box => [x0 + 40 * t, 50 + (t >= 0.4 ? 60 : 0), x0 + 40 * t + 80, 350];
  for (const [x0, expected] of [[200, 3.4], [-38, null]] as const) {
    const check = new OutOfSightCheck(640);
    let due: number | null = null;
    for (let i = 0; i <= 50; i += 1) {
      const t = i / 10;
      due ??= check.push(t, t <= 0.4 ? at(t, x0) : null, []);
    }
    assert.equal(due === null ? null : Math.round(due * 10) / 10, expected);
  }
});
