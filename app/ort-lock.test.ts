import assert from 'node:assert/strict';
import test from 'node:test';
import { createOrtLock } from './ort-lock.ts';

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('tác vụ runtime không bao giờ chạy chồng nhau', async () => {
  const lock = createOrtLock();
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const task = (name: string, ms: number) => lock.run(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(`start ${name}`);
    await tick(ms);
    order.push(`end ${name}`);
    active -= 1;
    return name;
  });
  // The loop's inference and a background verifier create/probe, started together.
  const results = await Promise.all([task('coco-run', 20), task('verifier-create', 5), task('verifier-probe', 1)]);
  assert.deepEqual(results, ['coco-run', 'verifier-create', 'verifier-probe']);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['start coco-run', 'end coco-run', 'start verifier-create', 'end verifier-create',
    'start verifier-probe', 'end verifier-probe']);
});

test('một tác vụ lỗi vẫn nhả khóa và lỗi được trả cho đúng nơi gọi', async () => {
  const lock = createOrtLock();
  const failing = lock.run(async () => { throw new Error('probe failed'); });
  const next = lock.run(async () => 'next ran');
  await assert.rejects(failing, /probe failed/);
  assert.equal(await next, 'next ran');
});

test('trả về đúng giá trị của tác vụ', async () => {
  const lock = createOrtLock();
  assert.equal(await lock.run(async () => 42), 42);
});

test('hết thời gian chờ trả lời ngay cho vòng lặp nhưng vẫn giữ khóa tới khi lệnh chạy thật xong', async () => {
  const { lockedRun } = await import('./ort-lock.ts');
  const lock = createOrtLock();
  let releaseRun!: () => void;
  const hungRun = new Promise<void>((resolve) => { releaseRun = resolve; });
  const timedOut = lockedRun(lock, () => Promise.race([hungRun.then(() => 'late'), tick(5).then(() => { throw new Error('timeout'); })]), () => hungRun);
  let verifierEntered = false;
  const verifier = lock.run(async () => { verifierEntered = true; });
  await assert.rejects(timedOut, /timeout/);
  await tick(10);
  assert.equal(verifierEntered, false, 'no other session may enter while the timed-out run still executes');
  releaseRun();
  await verifier;
  assert.equal(verifierEntered, true);
});

test('thời gian chờ chỉ tính khi đã giữ khóa, không tính lúc xếp hàng', async () => {
  const { lockedRun } = await import('./ort-lock.ts');
  const lock = createOrtLock();
  const slowLoad = lock.run(() => tick(30));
  let startedAt = 0;
  const queuedAt = Date.now();
  const run = lockedRun(lock, async () => { startedAt = Date.now(); return 'ok'; });
  await slowLoad;
  assert.equal(await run, 'ok');
  assert.ok(startedAt - queuedAt >= 25, 'the task starts only after the load releases the lock');
});
