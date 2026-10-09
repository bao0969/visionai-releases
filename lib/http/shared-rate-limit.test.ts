import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabaseAdapter } from '../db/adapter.ts';
import {
  consumeRateLimit,
  createInProcessRateLimit,
  ensureRateLimitSchema,
} from './shared-rate-limit.ts';
import { closeSharedRateLimitStoreForTests, consumeSharedRateLimit } from './shared-rate-limit-store.ts';

const local = (filename: string) => createDatabaseAdapter({ localFilename: filename, environment: {} });

test('the limit holds within a window and a new window starts over', async () => {
  const database = local(':memory:');
  await ensureRateLimitSchema(database);
  for (let i = 1; i <= 3; i += 1) {
    assert.deepEqual(await consumeRateLimit(database, 'k', 3, 60_000, 1_000 + i), { allowed: true, count: i });
  }
  assert.deepEqual(await consumeRateLimit(database, 'k', 3, 60_000, 30_000), { allowed: false, count: 4 });
  assert.deepEqual(await consumeRateLimit(database, 'other', 3, 60_000, 30_000), { allowed: true, count: 1 });
  // 60 s after the window opened at 1,001 ms it restarts.
  assert.deepEqual(await consumeRateLimit(database, 'k', 3, 60_000, 61_001), { allowed: true, count: 1 });
  database.close();
});

test('two server instances on one database share a single budget', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'visionai-rate-'));
  const filename = path.join(directory, 'limits.db');
  const first = local(filename);
  const second = local(filename);
  try {
    await ensureRateLimitSchema(first);
    const answers = [];
    for (let i = 0; i < 4; i += 1) {
      answers.push(await consumeRateLimit(i % 2 ? second : first, 'telegram-notify', 3, 60_000, 5_000 + i));
    }
    assert.deepEqual(answers.map((answer) => answer.allowed), [true, true, true, false]);
  } finally {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the per-process fallback counts the same way', () => {
  const limit = createInProcessRateLimit();
  assert.equal(limit.consume('k', 2, 1_000, 0).allowed, true);
  assert.equal(limit.consume('k', 2, 1_000, 10).allowed, true);
  assert.equal(limit.consume('k', 2, 1_000, 20).allowed, false);
  assert.equal(limit.consume('k', 2, 1_000, 1_000).allowed, true);
});

test('the store counts in the database, and per process only when it cannot', async (t) => {
  const original = { auth: process.env.VISIONAI_AUTH_DB, vercel: process.env.VERCEL };
  t.after(() => {
    closeSharedRateLimitStoreForTests();
    if (original.auth === undefined) delete process.env.VISIONAI_AUTH_DB;
    else process.env.VISIONAI_AUTH_DB = original.auth;
    if (original.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = original.vercel;
  });
  delete process.env.VERCEL;
  process.env.VISIONAI_AUTH_DB = ':memory:';
  closeSharedRateLimitStoreForTests();
  assert.equal((await consumeSharedRateLimit('k', 1, 60_000, 1)).scope, 'shared');
  assert.equal((await consumeSharedRateLimit('k', 1, 60_000, 2)).allowed, false);

  // A file where the database's directory should be: the store cannot open it.
  const directory = mkdtempSync(path.join(tmpdir(), 'visionai-rate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(path.join(directory, 'not-a-directory'), '');
  process.env.VISIONAI_AUTH_DB = path.join(directory, 'not-a-directory', 'limits.db');
  closeSharedRateLimitStoreForTests();
  const warn = t.mock.method(console, 'warn', () => undefined);
  const degraded = await consumeSharedRateLimit('k', 1, 60_000, 3);
  assert.equal(degraded.scope, 'in-process');
  assert.equal(degraded.allowed, true);
  assert.equal(warn.mock.callCount(), 1);
});
