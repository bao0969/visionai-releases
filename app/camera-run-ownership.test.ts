import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseCameraRun } from './camera-run-ownership.ts';

test('cancelling a delayed old model load cannot tear down a replacement remote stream', async () => {
  let current = 1;
  let destroys = 0;
  let stops = 0;
  const cleared: number[] = [];
  const slots = { hls: { current: { destroy() { destroys++; } } as { destroy(): void } | null },
    rtsp: { current: { async stop() { stops++; } } as { stop(): Promise<void> } | null },
    timer: { current: 1 as number | null } };
  let finishOldLoad: () => void = () => {};
  const oldLoad = new Promise<void>((resolve) => { finishOldLoad = resolve; });
  const oldStart = oldLoad.then(() => releaseCameraRun(1, current, slots, (id) => cleared.push(id)));
  // A real Stop tears A down, then B adopts new resources.
  current++;
  releaseCameraRun(current, current, slots, (id) => cleared.push(id));
  const replacement = { destroy() { destroys++; } };
  slots.hls.current = replacement;
  slots.rtsp.current = { async stop() { stops++; } };
  slots.timer.current = 2;
  finishOldLoad();
  await oldStart;
  assert.equal(slots.hls.current, replacement);
  assert.ok(slots.rtsp.current);
  assert.equal(slots.timer.current, 2);
  assert.equal(destroys, 1);
  assert.equal(stops, 1);
  assert.deepEqual(cleared, [1]);
  releaseCameraRun(current, current, slots, (id) => cleared.push(id));
  assert.equal(destroys, 2);
  assert.equal(stops, 2);
  assert.equal(slots.hls.current, null);
});
