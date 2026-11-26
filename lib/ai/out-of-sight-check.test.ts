import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OutOfSightCheck, type Box, type DetectorBox } from './out-of-sight-check.ts';

/** Written by training/experiments/fall_occlusion_20261126/export_check_fixture.py:
 * held-out, synthetically occluded clips at 10 Hz with the single-person track,
 * every detector box >= 0.35, and the prompt time Python gives (wait 3 s). */
type Clip = { id: string; fall: boolean; width: number; t: number[]; track: (number[] | null)[]; boxes: number[][][]; prompt: number | null; prompt_going_down: number | null };
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/out-of-sight-parity.json', import.meta.url), 'utf8')) as { wait_s: number; clips: Clip[] };

function run(clip: Clip, minDropShare = 0): number | null {
  const check = new OutOfSightCheck(clip.width, { waitS: fixture.wait_s, minDropShare });
  for (const [i, t] of clip.t.entries()) {
    const track = clip.track[i] ? (clip.track[i]!.slice(0, 4) as unknown as Box) : null;
    const due = check.push(t, track, clip.boxes[i].map((b) => b as unknown as DetectorBox));
    if (due !== null) return due;
  }
  return null;
}

test('the fixture has prompted falls and quiet clips of both kinds', () => {
  assert.ok(fixture.clips.filter((c) => c.prompt !== null).length >= 10);
  assert.ok(fixture.clips.some((c) => c.prompt === null && c.fall));
  assert.ok(fixture.clips.some((c) => c.prompt === null && !c.fall));
  assert.equal(fixture.clips.filter((c) => c.prompt !== null && !c.fall).length, 0, 'no non-fall was prompted in Python either');
});

test('TypeScript prompts exactly when Python prompts, at the same time', () => {
  for (const clip of fixture.clips) {
    const got = run(clip);
    if (clip.prompt === null) assert.equal(got, null, clip.id);
    else assert.ok(got !== null && Math.abs(got - clip.prompt) <= 1e-9, `${clip.id}: ${got} vs ${clip.prompt}`);
  }
});

test('with the going-down condition (the default) TypeScript still matches Python', () => {
  for (const clip of fixture.clips) {
    const got = run(clip, 0.1);
    if (clip.prompt_going_down === null) assert.equal(got, null, clip.id);
    else assert.ok(got !== null && Math.abs(got - clip.prompt_going_down) <= 1e-9, `${clip.id}: ${got} vs ${clip.prompt_going_down}`);
  }
  assert.ok(fixture.clips.some((c) => c.prompt_going_down !== null), 'the fixture has going-down prompts');
});

test('leaving through the frame edge or reappearing nearby does not prompt', () => {
  const tall: Box = [100, 50, 180, 350];
  const atEdge: Box = [2, 50, 80, 350];
  for (const [box, comeBack, expected] of [[tall, false, 3.4], [atEdge, false, null], [tall, true, null]] as const) {
    const check = new OutOfSightCheck(640, { minDropShare: 0 });
    let due: number | null = null;
    for (let i = 0; i <= 50; i += 1) {
      const t = i / 10;
      const visible = t <= 0.4;
      const near: DetectorBox[] = comeBack && t > 2 ? [[110, 200, 170, 350, 0.8]] : [];
      due ??= check.push(t, visible ? box : null, near);
    }
    assert.equal(due === null ? null : Math.round(due * 10) / 10, expected);
  }
});

test('nothing in the app imports the research check', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('../../', import.meta.url).pathname;
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !name.startsWith('out-of-sight-check') && readFileSync(path, 'utf8').includes('out-of-sight-check')) offenders.push(path);
    }
  };
  for (const dir of ['app', 'lib', 'electron']) { try { walk(join(root, dir)); } catch { /* missing */ } }
  assert.deepEqual(offenders, []);
});
