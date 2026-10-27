import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { setTursoClientFactoryForTests } from '../db/adapter.ts';
import {
  closeVideoEventStoreForTests,
  hydrateVideoEventSnapshots,
  insertSearchHistory,
  insertVideoEvent,
  listSearchHistory,
  queryVideoEvents,
} from './event-store.ts';

async function withStore(run: () => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-event-store-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests();
  try { await run(); }
  finally {
    await closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('attribute paths remain bound values even for SQL-shaped keys', () => withStore(async () => {
  await insertVideoEvent(event({ attributes: { clothing_color: 'red' } }));
  assert.equal((await queryVideoEvents({ attributes: { clothing_color: 'red' } })).length, 1);
  assert.deepEqual(await queryVideoEvents({ attributes: { ["x') AS TEXT)) = LOWER(?) OR 1=1 --"]: 'red' } }), []);
  assert.equal((await queryVideoEvents()).length, 1);
}));

function event(overrides: Partial<Parameters<typeof insertVideoEvent>[0]> = {}) {
  return {
    cameraId: 'camera-1', cameraName: 'Camera 1', objectType: 'person', label: 'Người',
    attributes: {}, zone: 'Cổng', confidence: 0.7, occurredAt: '2026-08-27T08:00:00.000Z', snapshot: null,
    ...overrides,
  };
}

test('deduplicates the same camera, object type, and non-empty zone within the window', () => withStore(async () => {
  const first = await insertVideoEvent(event({ id: 'first' }));
  const second = await insertVideoEvent(event({ id: 'second', occurredAt: '2026-08-27T08:00:09.000Z', confidence: 0.9 }));
  assert.equal(second?.id, first?.id);
  assert.equal(second?.confidence, 0.9);
  assert.equal((await queryVideoEvents()).length, 1);
}));

test('deduplicates concurrent unsourced inserts within the window', () => withStore(async () => {
  const [first, second] = await Promise.all([
    insertVideoEvent(event({ id: 'first' })),
    insertVideoEvent(event({ id: 'second', occurredAt: '2026-08-27T08:00:09.000Z', confidence: 0.9 })),
  ]);

  assert.equal(second?.id, first?.id);
  assert.equal(second?.confidence, 0.9);
  assert.equal((await queryVideoEvents()).length, 1);
}));

test('keeps matching object types from different cameras separate', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'first' }));
  await insertVideoEvent(event({ id: 'second', cameraId: 'camera-2', occurredAt: '2026-08-27T08:00:05.000Z' }));
  assert.equal((await queryVideoEvents()).length, 2);
}));

test('keeps matching camera and object events outside the window separate', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'first' }));
  await insertVideoEvent(event({ id: 'second', occurredAt: '2026-08-27T08:00:11.000Z' }));
  assert.equal((await queryVideoEvents()).length, 2);
}));

test('keeps different non-empty zones separate', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'first' }));
  await insertVideoEvent(event({ id: 'second', zone: 'Cửa sau', occurredAt: '2026-08-27T08:00:05.000Z' }));
  assert.equal((await queryVideoEvents()).length, 2);
}));

test('track IDs take priority over the camera, object, and zone heuristic', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'first', attributes: { track_id: 'track-1' } }));
  await insertVideoEvent(event({ id: 'second', attributes: { track_id: 'track-2' }, occurredAt: '2026-08-27T08:00:05.000Z' }));
  const duplicate = await insertVideoEvent(event({ id: 'third', objectType: 'car', zone: 'Bãi xe', attributes: { track_id: 'track-1' }, occurredAt: '2026-08-27T08:00:06.000Z' }));
  assert.equal(duplicate?.id, 'first');
  assert.equal((await queryVideoEvents()).length, 2);
}));

test('different behaviours of one tracked person are separate events, and a merge keeps the image and its description together', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'phone', label: 'Ngồi cầm điện thoại', attributes: { track_id: 1, behavior: 'sitting_phone', frame_id: 10 } }));
  const knife = await insertVideoEvent(event({ id: 'knife', label: 'Cầm dao', confidence: 0.8, snapshot: 'data:image/jpeg;base64,AAAA',
    attributes: { track_id: 1, behavior: 'held_knife', frame_id: 30 }, occurredAt: '2026-08-27T08:00:02.000Z' }));
  assert.equal(knife?.id, 'knife');
  assert.equal((await queryVideoEvents()).length, 2);
  const merged = await insertVideoEvent(event({ id: 'phone-better', label: 'Ngồi cầm điện thoại (rõ hơn)', confidence: 0.9,
    snapshot: 'data:image/jpeg;base64,BBBB', attributes: { track_id: 1, behavior: 'sitting_phone', frame_id: 40 },
    occurredAt: '2026-08-27T08:00:04.000Z' }));
  assert.equal(merged?.id, 'phone');
  assert.equal(merged?.snapshot, 'data:image/jpeg;base64,BBBB');
  assert.equal(merged?.label, 'Ngồi cầm điện thoại (rõ hơn)');
  assert.equal(merged?.attributes.frame_id, 40, 'the frame id describes the stored snapshot');
}));

test('preserves event and search-history semantics through the mocked Turso path', async () => {
  const sqlite = new Database(':memory:');
  const original = {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  let remoteCalls = 0;
  function run(statement: string | { sql: string; args?: unknown[] }) {
    remoteCalls += 1;
    const input = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
    const prepared = sqlite.prepare(input.sql);
    if (prepared.reader) return { rows: prepared.all(...(input.args || [])), rowsAffected: 0 };
    const result = prepared.run(...(input.args || []));
    return { rows: [], rowsAffected: result.changes };
  }
  setTursoClientFactoryForTests(() => ({
    async execute(statement) { return run(statement as never) as never; },
    async batch(statements) {
      return sqlite.transaction(() => statements.map((statement) => run(statement as never)))() as never;
    },
    close() { sqlite.close(); },
  }));
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = 'https://example.invalid';
  process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
  await closeVideoEventStoreForTests();

  try {
    const first = await insertVideoEvent(event({ id: 'first' }));
    const duplicate = await insertVideoEvent(event({ id: 'duplicate', occurredAt: '2026-08-27T08:00:09.000Z', confidence: 0.9 }));
    const sourced = await insertVideoEvent(event({ id: 'legacy-1', source: 'legacy', sourceEventId: 'same' }));
    const sourcedAgain = await insertVideoEvent(event({ id: 'legacy-2', source: 'legacy', sourceEventId: 'same' }));
    await insertSearchHistory('người ở cổng', { objectType: 'person' }, 2);

    assert.ok(remoteCalls > 0);
    assert.equal(duplicate?.id, first?.id);
    assert.equal(duplicate?.confidence, 0.9);
    assert.equal(sourcedAgain?.id, sourced?.id);
    assert.deepEqual((await queryVideoEvents({ zoneOrCamera: 'cong' })).map((item) => item.id), ['first', 'legacy-1']);
    assert.equal((await listSearchHistory(500)).length, 1);
  } finally {
    await closeVideoEventStoreForTests();
    setTursoClientFactoryForTests();
    restoreEnvironment('VERCEL', original.vercel);
    restoreEnvironment('TURSO_DATABASE_URL', original.url);
    restoreEnvironment('TURSO_AUTH_TOKEN', original.token);
  }
});

test('does not swallow Turso query errors after initialization', async () => {
  const sqlite = new Database(':memory:');
  const original = {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  function run(statement: string | { sql: string; args?: unknown[] }) {
    const input = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
    if (/^SELECT id, camera_id[\s\S]* FROM video_events/i.test(input.sql.trim())) throw new Error('network unavailable');
    const prepared = sqlite.prepare(input.sql);
    if (prepared.reader) return { rows: prepared.all(...(input.args || [])), rowsAffected: 0 };
    const result = prepared.run(...(input.args || []));
    return { rows: [], rowsAffected: result.changes };
  }
  setTursoClientFactoryForTests(() => ({
    async execute(statement) { return run(statement as never) as never; },
    async batch(statements) {
      return sqlite.transaction(() => statements.map((statement) => run(statement as never)))() as never;
    },
    close() { sqlite.close(); },
  }));
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = 'https://example.invalid';
  process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
  await closeVideoEventStoreForTests();

  try {
    await assert.rejects(queryVideoEvents(), /Remote Turso query failed/);
  } finally {
    await closeVideoEventStoreForTests();
    setTursoClientFactoryForTests();
    restoreEnvironment('VERCEL', original.vercel);
    restoreEnvironment('TURSO_DATABASE_URL', original.url);
    restoreEnvironment('TURSO_AUTH_TOKEN', original.token);
  }
});

test('a query without snapshots reads no image bytes; the default still returns them', () => withStore(async () => {
  const snapshot = `data:image/jpeg;base64,${'A'.repeat(4_000)}`;
  await insertVideoEvent(event({ id: 'with-image', source: 'test', sourceEventId: '1', snapshot }));
  await insertVideoEvent(event({ id: 'without-image', source: 'test', sourceEventId: '2', occurredAt: '2026-08-27T07:00:00.000Z' }));
  assert.deepEqual((await queryVideoEvents({}, { snapshots: false })).map((item) => [item.id, item.snapshot]),
    [['with-image', null], ['without-image', null]]);
  assert.deepEqual((await queryVideoEvents()).map((item) => [item.id, item.snapshot]),
    [['with-image', snapshot], ['without-image', null]]);
}));

test('hydration keeps the given order, tolerates unknown ids, and binds every id', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'a', source: 'test', sourceEventId: 'a', snapshot: 'data:image/jpeg;base64,QQ==' }));
  await insertVideoEvent(event({ id: 'b', source: 'test', sourceEventId: 'b', snapshot: 'data:image/jpeg;base64,Qg==' }));
  const listed = await queryVideoEvents({}, { snapshots: false });
  const missing = { ...listed[0], id: "x') OR 1=1 --", snapshot: null };
  const hydrated = await hydrateVideoEventSnapshots([listed.find((item) => item.id === 'b')!, missing, listed.find((item) => item.id === 'a')!]);
  assert.deepEqual(hydrated.map((item) => [item.id, item.snapshot]),
    [['b', 'data:image/jpeg;base64,Qg=='], ["x') OR 1=1 --", null], ['a', 'data:image/jpeg;base64,QQ==']]);
  assert.deepEqual(await hydrateVideoEventSnapshots([]), []);
}));

test('hydration does not swallow Turso errors', async () => {
  const sqlite = new Database(':memory:');
  const original = {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  function run(statement: string | { sql: string; args?: unknown[] }) {
    const input = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
    if (/WHERE snapshot IS NOT NULL AND id IN/i.test(input.sql)) throw new Error('network unavailable');
    const prepared = sqlite.prepare(input.sql);
    if (prepared.reader) return { rows: prepared.all(...(input.args || [])), rowsAffected: 0 };
    const result = prepared.run(...(input.args || []));
    return { rows: [], rowsAffected: result.changes };
  }
  setTursoClientFactoryForTests(() => ({
    async execute(statement) { return run(statement as never) as never; },
    async batch(statements) {
      return sqlite.transaction(() => statements.map((statement) => run(statement as never)))() as never;
    },
    close() { sqlite.close(); },
  }));
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = 'https://example.invalid';
  process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
  await closeVideoEventStoreForTests();

  try {
    await insertVideoEvent(event({ id: 'first', snapshot: 'data:image/jpeg;base64,QQ==' }));
    assert.equal((await queryVideoEvents({}, { snapshots: false })).length, 1);
    await assert.rejects(queryVideoEvents(), /Remote Turso query failed|network unavailable/);
  } finally {
    await closeVideoEventStoreForTests();
    setTursoClientFactoryForTests();
    restoreEnvironment('VERCEL', original.vercel);
    restoreEnvironment('TURSO_DATABASE_URL', original.url);
    restoreEnvironment('TURSO_AUTH_TOKEN', original.token);
  }
});

test('a merge during hydration keeps the new image and its matching metadata together', () => withStore(async () => {
  await insertVideoEvent(event({ id: 'scene', label: 'Old frame', confidence: 0.6,
    attributes: { track_id: 'same-person', frame_id: 1 }, snapshot: 'data:image/jpeg;base64,QQ==' }));
  const metadata = await queryVideoEvents({}, { snapshots: false });
  await insertVideoEvent(event({ id: 'new-frame', label: 'New frame', confidence: 0.9,
    attributes: { track_id: 'same-person', frame_id: 2 }, snapshot: 'data:image/jpeg;base64,Qg==',
    occurredAt: '2026-08-27T08:00:01.000Z' }));
  const [hydrated] = await hydrateVideoEventSnapshots(metadata);
  assert.equal(hydrated.snapshot, 'data:image/jpeg;base64,Qg==');
  assert.equal(hydrated.label, 'New frame');
  assert.equal(hydrated.attributes.frame_id, 2);
}));

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
