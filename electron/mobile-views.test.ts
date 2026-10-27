import assert from 'node:assert/strict';
import test from 'node:test';
import { MobileViewRegistry, VIEW_EXPIRED, VIEW_REVOKED, type MobileView } from './mobile-views.ts';

class FakeFfmpeg {
  kills = 0;
  kill() { this.kills += 1; }
}

function setup() {
  const cleaned: string[] = [];
  const registry = new MobileViewRegistry<FakeFfmpeg>((directory) => cleaned.push(directory));
  const open = (token: string, cameraId: string, now = 1_000): MobileView<FakeFfmpeg> => {
    const view = { token, cameraId, directory: `dir-${token}`, process: new FakeFfmpeg(), expiresAt: now + 30 * 60_000, lastReadAt: now };
    registry.add(view);
    return view;
  };
  return { registry, cleaned, open };
}

test('deleting a camera revokes every phone view of it and only those', () => {
  const { registry, cleaned, open } = setup();
  const a1 = open('token-a1', 'camera-a');
  const a2 = open('token-a2', 'camera-a');
  const b = open('token-b', 'camera-b');

  assert.equal(registry.stopCamera('camera-a'), 2);
  assert.equal(a1.process.kills, 1);
  assert.equal(a2.process.kills, 1);
  assert.equal(b.process.kills, 0);
  assert.deepEqual(cleaned.sort(), ['dir-token-a1', 'dir-token-a2']);
  assert.equal(registry.get('token-a1'), undefined);
  assert.equal(registry.size, 1);
  assert.equal(registry.stopCamera('camera-a'), 0);
});

test('an HLS read of a revoked camera is refused and stops its FFmpeg at once', () => {
  const { registry, cleaned, open } = setup();
  const view = open('token-a', 'camera-a');
  let allowed = true;
  const decide = (now: number) => registry.serve('token-a', now, () => allowed);

  const served = decide(5_000);
  assert.equal(served.ok, true);
  assert.equal(view.lastReadAt, 5_000);

  allowed = false;  // the camera was deleted on the desktop
  assert.deepEqual(decide(6_000), { ok: false, status: 403, error: VIEW_REVOKED });
  assert.equal(view.process.kills, 1);
  assert.deepEqual(cleaned, ['dir-token-a']);

  // The token is dead even if the camera came back under the same id.
  allowed = true;
  assert.deepEqual(decide(7_000), { ok: false, status: 403, error: VIEW_EXPIRED });
  assert.equal(view.process.kills, 1);
});

test('a store that cannot answer fails closed at the HLS boundary', () => {
  const { registry, open } = setup();
  const view = open('token-a', 'camera-a');
  const decision = registry.serve('token-a', 2_000, () => { throw new Error('store unreadable'); });
  assert.deepEqual(decision, { ok: false, status: 403, error: VIEW_REVOKED });
  assert.equal(view.process.kills, 1);
});

test('expired and unknown tokens are refused without touching other views', () => {
  const { registry, open } = setup();
  const view = open('token-a', 'camera-a', 0);
  assert.deepEqual(registry.serve('token-x', 1, () => true), { ok: false, status: 403, error: VIEW_EXPIRED });
  assert.deepEqual(registry.serve('token-a', 31 * 60_000, () => true), { ok: false, status: 403, error: VIEW_EXPIRED });
  assert.equal(view.process.kills, 0);
  registry.reap(31 * 60_000, 45_000);
  assert.equal(view.process.kills, 1);
  assert.equal(registry.size, 0);
});

test('a view is killed and cleaned exactly once however many paths stop it', () => {
  const { registry, cleaned, open } = setup();
  const view = open('token-a', 'camera-a');
  assert.equal(registry.stop(view), true);
  // FFmpeg's exit handler, the playlist timeout and shutdown all call stop again.
  assert.equal(registry.stop(view), false);
  registry.stopCamera('camera-a');
  registry.stopAll();
  assert.equal(view.process.kills, 1);
  assert.deepEqual(cleaned, ['dir-token-a']);

  const idle = open('token-b', 'camera-b', 0);
  registry.reap(46_000, 45_000);
  assert.equal(idle.process.kills, 1);
});
