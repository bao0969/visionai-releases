import assert from 'node:assert/strict';
import test from 'node:test';
import { singleFlightRefresh } from './single-flight-refresh.ts';

test('poll ticks share one in-flight request and recover after its failure', async () => {
  let calls = 0;
  let fail: (reason: Error) => void = () => {};
  const refresh = singleFlightRefresh(async () => {
    calls++;
    if (calls === 1) await new Promise<void>((_, reject) => { fail = reject; });
  });
  const first = refresh();
  assert.equal(refresh(), first);
  await Promise.resolve();
  for (let index = 0; index < 20; index++) assert.equal(refresh(), first);
  assert.equal(calls, 1);
  fail(new Error('fixture outage'));
  await assert.rejects(first, /outage/);
  await refresh();
  assert.equal(calls, 2);
});

test('a mutation requests a fresh snapshot after a pre-mutation poll without duplicating idle reads', async () => {
  let calls = 0;
  let finish: () => void = () => {};
  const refresh = singleFlightRefresh(async () => {
    calls++;
    if (calls === 1) await new Promise<void>((resolve) => { finish = resolve; });
  });
  const old = refresh();
  await Promise.resolve();
  const updated = refresh(true);
  const alsoUpdated = refresh(true);
  finish();
  await Promise.all([old, updated, alsoUpdated]);
  assert.equal(calls, 2, 'concurrent mutations share the one new snapshot');
  await refresh(true);
  assert.equal(calls, 3, 'no pending request needs just one new fetch');
});
