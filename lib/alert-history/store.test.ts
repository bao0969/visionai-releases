import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { setTursoClientFactoryForTests } from '../db/adapter.ts';
import {
  ALERT_HISTORY_IMAGE_LIMIT,
  ALERT_HISTORY_LIMIT,
  clearAlerts,
  closeAlertHistoryStoreForTests,
  insertAlert,
  listAlerts,
  updateAlertFeedback,
} from './store.ts';

async function withStore(run: () => Promise<void>) {
  const original = {
    filename: process.env.VISIONAI_ALERT_HISTORY_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VISIONAI_ALERT_HISTORY_DB = ':memory:';
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  closeAlertHistoryStoreForTests();
  try { await run(); }
  finally {
    closeAlertHistoryStoreForTests();
    restoreEnvironment('VISIONAI_ALERT_HISTORY_DB', original.filename);
    restoreEnvironment('VERCEL', original.vercel);
    restoreEnvironment('TURSO_DATABASE_URL', original.url);
    restoreEnvironment('TURSO_AUTH_TOKEN', original.token);
  }
}

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function alert(index: number) {
  return {
    id: `alert-${index}`,
    label: `Cảnh báo ${index}`,
    level: index % 2 ? 'warning' as const : 'danger' as const,
    time: `time-${index}`,
    occurredAt: new Date(Date.UTC(2026, 7, 27, 8, 0, index)).toISOString(),
    cameraId: `camera-${index % 2}`,
    image: `data:image/jpeg;base64,${index}`,
    createdAt: new Date(Date.UTC(2026, 7, 27, 8, 0, index)).toISOString(),
  };
}

test('inserts and lists alerts newest first', () => withStore(async () => {
  assert.equal((await insertAlert(alert(1)))?.id, 'alert-1');
  await insertAlert(alert(2));
  assert.deepEqual((await listAlerts()).map((item) => item.id), ['alert-2', 'alert-1']);
}));

test('updates persisted feedback and clears history', () => withStore(async () => {
  await insertAlert(alert(1));
  const updated = await updateAlertFeedback('alert-1', 'wrong', ['false_positive', 'weapon_wrong']);
  assert.deepEqual(updated?.feedback, { verdict: 'wrong', reasons: ['false_positive', 'weapon_wrong'] });
  assert.deepEqual((await listAlerts())[0].feedback, updated?.feedback);
  assert.equal(await clearAlerts(), true);
  assert.deepEqual(await listAlerts(), []);
}));

test('a retried delivery keeps operator feedback, its image and its place in history', () => withStore(async () => {
  await insertAlert(alert(1));
  await insertAlert(alert(2));
  await updateAlertFeedback('alert-1', 'wrong', ['false_positive']);
  const retried = await insertAlert({
    ...alert(1),
    image: undefined,
    createdAt: new Date(Date.UTC(2026, 7, 27, 9)).toISOString(),
  });
  assert.deepEqual(retried?.feedback, { verdict: 'wrong', reasons: ['false_positive'] });
  assert.equal(retried?.image, alert(1).image);
  assert.equal(retried?.createdAt, alert(1).createdAt);
  assert.deepEqual((await listAlerts()).map((item) => item.id), ['alert-2', 'alert-1']);
}));

test('caps records and keeps images only on the newest alerts', () => withStore(async () => {
  for (let index = 0; index < ALERT_HISTORY_LIMIT + 5; index += 1) await insertAlert(alert(index));
  const stored = await listAlerts(ALERT_HISTORY_LIMIT);
  assert.equal(stored.length, ALERT_HISTORY_LIMIT);
  assert.equal(stored[0].id, `alert-${ALERT_HISTORY_LIMIT + 4}`);
  assert.equal(stored.at(-1)?.id, 'alert-5');
  assert.equal(stored.filter((item) => item.image).length, ALERT_HISTORY_IMAGE_LIMIT);
  assert.ok(stored.slice(0, ALERT_HISTORY_IMAGE_LIMIT).every((item) => item.image));
  assert.ok(stored.slice(ALERT_HISTORY_IMAGE_LIMIT).every((item) => !item.image));
}));

test('preserves alert semantics through the mocked Turso path', async () => {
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
  closeAlertHistoryStoreForTests();

  try {
    for (let index = 0; index < ALERT_HISTORY_LIMIT + 5; index += 1) await insertAlert(alert(index));
    const updated = await updateAlertFeedback('alert-54', 'wrong', ['false_positive', 'weapon_wrong']);
    const stored = await listAlerts();

    assert.ok(remoteCalls > 0);
    assert.deepEqual(updated?.feedback, { verdict: 'wrong', reasons: ['false_positive', 'weapon_wrong'] });
    assert.equal(stored.length, ALERT_HISTORY_LIMIT);
    assert.equal(stored[0].id, 'alert-54');
    assert.equal(stored.at(-1)?.id, 'alert-5');
    assert.equal(stored.filter((item) => item.image).length, ALERT_HISTORY_IMAGE_LIMIT);
    assert.equal(await clearAlerts(), true);
    assert.deepEqual(await listAlerts(), []);
  } finally {
    closeAlertHistoryStoreForTests();
    setTursoClientFactoryForTests();
    restoreEnvironment('VERCEL', original.vercel);
    restoreEnvironment('TURSO_DATABASE_URL', original.url);
    restoreEnvironment('TURSO_AUTH_TOKEN', original.token);
  }
});
