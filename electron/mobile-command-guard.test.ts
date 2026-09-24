import assert from 'node:assert/strict';
import test from 'node:test';
import { MobileCommandGuard } from './mobile-command-guard.ts';

test('network retries while ONVIF is pending execute once', async () => {
  const guard = new MobileCommandGuard<number>();
  let calls = 0;
  let finish!: (value: number) => void;
  const first = guard.run('one', 'camera-a', () => { calls += 1; return new Promise<number>((resolve) => { finish = resolve; }); });
  const second = guard.run('one', 'camera-a', () => { calls += 1; return Promise.resolve(2); });
  await Promise.resolve();
  assert.equal(calls, 1);
  finish(1);
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(await guard.run('next', 'camera-a', async () => ++calls), 2);
});

test('utterance id cannot be reused for another camera', async () => {
  const guard = new MobileCommandGuard<boolean>();
  await guard.run('one', 'camera-a', async () => true);
  assert.throws(() => guard.run('one', 'camera-b', async () => false));
});
