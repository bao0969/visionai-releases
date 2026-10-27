import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { setTursoClientFactoryForTests } from '../db/adapter.ts';
import { closeVideoEventStoreForTests, insertVideoEvent, listSearchHistory } from './event-store.ts';
import { searchVideoEvents, search_video } from './search-service.ts';

test('searches an isolated SQLite event index and records history', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-video-search-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests();
  try {
    await insertVideoEvent({
      id: 'person-red-gate', cameraId: 'camera-3', cameraName: 'Camera 3 - Cổng', objectType: 'person',
      label: 'Người mặc áo đỏ', attributes: { clothing_color: 'red', count: 3 }, zone: 'Cổng', confidence: 0.92,
      occurredAt: new Date().toISOString(), snapshot: 'data:image/jpeg;base64,AA==',
    });
    await insertVideoEvent({
      id: 'white-car', cameraId: 'camera-2', cameraName: 'Camera bãi xe', objectType: 'car',
      label: 'Xe trắng', attributes: { vehicle_color: 'white' }, zone: 'Bãi xe', confidence: 0.85,
      occurredAt: new Date().toISOString(), snapshot: null,
    });

    const people = await searchVideoEvents('Tìm người mặc áo đỏ ở cổng');
    assert.equal(people.totalResults, 1);
    assert.equal(people.results[0]?.id, 'person-red-gate');
    const camera = await searchVideoEvents('Tìm người ở camera 3');
    assert.equal(camera.results[0]?.cameraId, 'camera-3');
    const counted = await searchVideoEvents('Tìm đoạn có 3 người đứng trước cổng');
    assert.equal(counted.totalResults, 1);
    const wrapper = await search_video({ query: 'Tìm xe trắng ở bãi xe', camera_id: 'camera-2', limit: 5 });
    assert.equal(wrapper.results[0]?.id, 'white-car');
    assert.equal((await listSearchHistory(10)).length, 4);
  } finally {
    await closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a search reads snapshot bytes only for the ranked results it returns', async () => {
  const sqlite = new Database(':memory:');
  const original = { vercel: process.env.VERCEL, url: process.env.TURSO_DATABASE_URL, token: process.env.TURSO_AUTH_TOKEN };
  let snapshotBytesRead = 0;
  function run(statement: string | { sql: string; args?: unknown[] }) {
    const input = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
    const prepared = sqlite.prepare(input.sql);
    if (prepared.reader) {
      const rows = prepared.all(...(input.args || [])) as Array<Record<string, unknown>>;
      for (const row of rows) if (typeof row.snapshot === 'string') snapshotBytesRead += Buffer.byteLength(row.snapshot);
      return { rows, rowsAffected: 0 };
    }
    return { rows: [], rowsAffected: prepared.run(...(input.args || [])).changes };
  }
  setTursoClientFactoryForTests(() => ({
    async execute(statement) { return run(statement as never) as never; },
    async batch(statements) { return sqlite.transaction(() => statements.map((statement) => run(statement as never)))() as never; },
    close() { sqlite.close(); },
  }));
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = 'https://example.invalid';
  process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
  await closeVideoEventStoreForTests();
  const snapshot = `data:image/jpeg;base64,${'A'.repeat(20_000)}`;
  const occurredAt = new Date(Date.now() - 60 * 60_000).toISOString();
  try {
    for (let index = 0; index < 120; index += 1) {
      await insertVideoEvent({
        id: `event-${String(index).padStart(3, '0')}`, cameraId: 'camera-1', cameraName: 'Camera 1 - Cổng', objectType: 'person',
        label: 'Người', attributes: {}, zone: 'Cổng', confidence: index / 200, occurredAt, snapshot,
        source: 'test', sourceEventId: String(index),
      });
    }
    const expected = ['event-119', 'event-118', 'event-117', 'event-116', 'event-115'];

    snapshotBytesRead = 0;
    const found = await searchVideoEvents('Tìm người', { limit: 5 });
    assert.deepEqual(found.results.map((item) => item.id), expected);
    assert.ok(found.results.every((item) => item.snapshot === snapshot));
    // Before: all 100 ranked candidates' images were read (100 × 20 KB) to return 5.
    assert.equal(snapshotBytesRead, 5 * Buffer.byteLength(snapshot));

    snapshotBytesRead = 0;
    const located = await searchVideoEvents('Tìm người ở cổng', { limit: 5 });
    assert.deepEqual(located.results.map((item) => item.id), expected);
    assert.equal(snapshotBytesRead, 5 * Buffer.byteLength(snapshot), 'the 500-row location pool is read without images');

    snapshotBytesRead = 0;
    const counted = await search_video({ query: 'Tìm người', limit: 100, snapshots: false });
    assert.equal(counted.totalResults, 100);
    assert.ok(counted.results.every((item) => item.snapshot === null));
    assert.equal(snapshotBytesRead, 0);
  } finally {
    await closeVideoEventStoreForTests();
    setTursoClientFactoryForTests();
    for (const [name, value] of [['VERCEL', original.vercel], ['TURSO_DATABASE_URL', original.url], ['TURSO_AUTH_TOKEN', original.token]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test('zero-result search has a stable empty response', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-video-empty-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests();
  try {
    assert.deepEqual((await searchVideoEvents('Tìm xe hôm nay')).results, []);
    assert.equal((await searchVideoEvents('Tìm xe hôm nay')).totalResults, 0);
    await assert.doesNotReject(searchVideoEvents(''));
  } finally {
    await closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
