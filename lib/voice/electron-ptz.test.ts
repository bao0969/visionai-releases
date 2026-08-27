import assert from 'node:assert/strict';
import test from 'node:test';
import { PtzMovementSafety } from '../../electron/ptz-movement-safety.ts';

test('continuous move auto-stops and explicit stop cancels the pending timer', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const log: string[] = [];
  const safety = new PtzMovementSafety(2_000, async (_cameraId, client: string) => { log.push(`stop:${client}`); });
  await safety.replace('one', 'first');
  context.mock.timers.tick(2_000);
  await Promise.resolve();
  assert.deepEqual(log, ['stop:first']);

  log.length = 0;
  await safety.replace('one', 'second');
  await safety.stop('one', async () => 'fallback');
  context.mock.timers.tick(2_000);
  await Promise.resolve();
  assert.deepEqual(log, ['stop:second']);

  log.length = 0;
  await safety.replace('one', 'third');
  await safety.replace('one', 'fourth');
  assert.deepEqual(log, ['stop:third']);
  context.mock.timers.reset();
});
