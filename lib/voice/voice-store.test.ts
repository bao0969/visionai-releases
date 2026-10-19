import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createDatabaseAdapter } from '../db/adapter.ts';
import {
  closeVoiceStoreForTests,
  getLastVoiceInteraction,
  getVoiceSettings,
  insertVoiceInteraction,
  migrateVoiceStore,
  saveVoiceSettings,
  updateVoiceInteractionResult,
  upsertVoiceSession,
} from './voice-store.ts';

test('adds voice tables and columns without disturbing existing search data', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-migration-'));
  const filename = path.join(directory, 'events.db');
  const seed = new Database(filename);
  seed.exec(`
    CREATE TABLE video_events (id TEXT PRIMARY KEY, camera_id TEXT, camera_name TEXT, object_type TEXT, label TEXT,
      attributes TEXT, zone TEXT, confidence REAL, occurred_at TEXT, snapshot TEXT, created_at TEXT);
    CREATE TABLE search_history (id TEXT PRIMARY KEY, query TEXT, parsed_query TEXT, result_count INTEGER, created_at TEXT);
    INSERT INTO video_events VALUES ('event-1','camera-1','Camera 1','person','Người','{}','Cổng',0.9,'2026-01-01',NULL,'2026-01-01');
    INSERT INTO search_history VALUES ('search-1','tìm người','{}',1,'2026-01-01');
    CREATE TABLE voice_assistant_settings (camera_id TEXT PRIMARY KEY);
  `);
  seed.close();
  process.env.VISIONAI_VIDEO_EVENTS_DB = filename;
  closeVoiceStoreForTests();
  try {
    assert.equal((await getVoiceSettings('camera-1')).enabled, false);
    assert.equal((await saveVoiceSettings('camera-1', { enabled: true })).enabled, true);
    closeVoiceStoreForTests();
    const migrated = new Database(filename);
    const tables = migrated.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>;
    assert.ok(tables.some((row) => row.name === 'voice_sessions'));
    assert.ok(tables.some((row) => row.name === 'voice_interactions'));
    const columns = migrated.pragma('table_info(voice_assistant_settings)') as Array<{ name: string }>;
    assert.ok(['enabled', 'activation_mode', 'voice_ptz_enabled', 'updated_at'].every((name) => columns.some((column) => column.name === name)));
    assert.equal((await getVoiceSettings('camera-1')).voice_ptz_enabled, false);
    const interactionColumns = migrated.pragma('table_info(voice_interactions)') as Array<{ name: string }>;
    assert.ok(['action_params', 'action_result'].every((name) => interactionColumns.some((column) => column.name === name)));
    assert.equal((migrated.prepare('SELECT COUNT(*) AS count FROM video_events').get() as { count: number }).count, 1);
    assert.equal((migrated.prepare('SELECT COUNT(*) AS count FROM search_history').get() as { count: number }).count, 1);
    migrated.close();
  } finally {
    closeVoiceStoreForTests(); delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// --- The reason for the move ------------------------------------------------
// The store used to open its own better-sqlite3 handle. On Vercel the filesystem
// is ephemeral and effectively read-only outside /tmp, so those writes either
// failed or vanished between invocations - while alert history and video search,
// already on the shared adapter, persisted to Turso.

test('dùng chung adapter nên deploy Vercel không còn ghi vào SQLite cục bộ', () => {
  const source = fs.readFileSync(new URL('./voice-store.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'better-sqlite3'/, 'không được mở SQLite trực tiếp nữa');
  assert.match(source, /createDatabaseAdapter/);
});

test('migration giữ nguyên dữ liệu cũ và chạy lại được nhiều lần', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-idempotent-'));
  const filename = path.join(directory, 'events.db');
  process.env.VISIONAI_VIDEO_EVENTS_DB = filename;
  closeVoiceStoreForTests();
  try {
    await saveVoiceSettings('camera-1', { enabled: true, wake_phrase: 'xin chào' });
    closeVoiceStoreForTests();

    // Re-opening runs the migration again over a database that is already current.
    const reopened = await getVoiceSettings('camera-1');
    assert.equal(reopened.enabled, true, 'dữ liệu phải sống qua lần migrate thứ hai');
    assert.equal(reopened.wake_phrase, 'xin chào');

    const adapter = createDatabaseAdapter({ localFilename: filename });
    await migrateVoiceStore(adapter);
    await migrateVoiceStore(adapter);
    const rows = await adapter.execute({ sql: 'SELECT * FROM voice_assistant_settings' });
    assert.equal(rows.rows.length, 1, 'migrate lại không được nhân bản hay xóa hàng');
    adapter.close();
  } finally {
    closeVoiceStoreForTests(); delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('lịch sử tương tác lưu và đọc lại được qua adapter', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-history-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  closeVoiceStoreForTests();
  try {
    const inserted = await insertVoiceInteraction({
      session_id: 'session-1', camera_id: 'camera-1', transcript: 'tìm người ở cổng', intent: 'search',
      spoken_response: 'Đã tìm thấy 1 kết quả.', status: 'pending',
      stt_latency_ms: null, agent_latency_ms: 12.5, tts_latency_ms: null, total_latency_ms: 12.5,
      action_params: null, action_result: null,
    });
    await updateVoiceInteractionResult(inserted.id, {
      status: 'completed', actionResult: '{"ok":true}', totalLatencyMs: 40,
    });
    const last = await getLastVoiceInteraction('camera-1');
    assert.equal(last?.id, inserted.id);
    assert.equal(last?.status, 'completed');
    assert.equal(last?.action_result, '{"ok":true}');
    assert.equal(last?.total_latency_ms, 40);
    assert.equal(last?.stt_latency_ms, null, 'null phải đọc lại là null, không phải 0');
    assert.equal(await getLastVoiceInteraction('camera-khac'), null);
  } finally {
    closeVoiceStoreForTests(); delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('session thoại được ghi lại qua adapter', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-session-'));
  const filename = path.join(directory, 'events.db');
  process.env.VISIONAI_VIDEO_EVENTS_DB = filename;
  closeVoiceStoreForTests();
  try {
    await upsertVoiceSession({
      id: 'session-1', cameraId: 'camera-1', startedAt: '2026-09-13T00:00:00.000Z',
      lastActivityAt: '2026-09-13T00:00:05.000Z', activeCameraId: 'camera-1', context: { lastQuery: 'ai' },
    });
    await upsertVoiceSession({
      id: 'session-1', cameraId: 'camera-1', startedAt: '2026-09-13T00:00:00.000Z',
      lastActivityAt: '2026-09-13T00:00:09.000Z', activeCameraId: 'camera-2', context: { lastQuery: 'bê' },
    });
    closeVoiceStoreForTests();
    const adapter = createDatabaseAdapter({ localFilename: filename });
    const rows = await adapter.execute({ sql: 'SELECT * FROM voice_sessions' });
    assert.equal(rows.rows.length, 1, 'cùng id là cập nhật, không phải thêm mới');
    assert.equal(rows.rows[0].active_camera_id, 'camera-2');
    assert.equal(rows.rows[0].last_activity_at, '2026-09-13T00:00:09.000Z');
    adapter.close();
  } finally {
    closeVoiceStoreForTests(); delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a deployment never reports a settings change it could not store', async () => {
  const { setTursoClientFactoryForTests } = await import('../db/adapter.ts');
  const { VoiceStoreUnavailableError } = await import('./voice-store.ts');
  const backing = new Database(':memory:');
  let failWrites = false;
  const run = (statement: { sql: string; args?: unknown[] }) => {
    if (failWrites && /^\s*INSERT INTO voice_assistant_settings/.test(statement.sql)) throw new Error('write refused');
    const prepared = backing.prepare(statement.sql);
    const args = (statement.args ?? []) as unknown[];
    return prepared.reader ? { rows: prepared.all(...args), rowsAffected: 0 } : { rows: [], rowsAffected: prepared.run(...args).changes };
  };
  setTursoClientFactoryForTests(() => ({
    execute: async (statement: { sql: string; args?: unknown[] }) => run(statement),
    batch: async (statements: { sql: string; args?: unknown[] }[]) => statements.map(run),
    close: () => undefined,
  }) as never);
  process.env.TURSO_DATABASE_URL = 'libsql://voice-store-test.invalid';
  process.env.TURSO_AUTH_TOKEN = 'test-token';
  closeVoiceStoreForTests();
  try {
    assert.equal((await saveVoiceSettings('camera-1', { voice_ptz_enabled: true })).voice_ptz_enabled, true);
    failWrites = true;
    await assert.rejects(saveVoiceSettings('camera-1', { voice_ptz_enabled: false }), VoiceStoreUnavailableError);
    assert.equal((await getVoiceSettings('camera-1')).voice_ptz_enabled, true, 'the stored value is what the caller must be told');
  } finally {
    closeVoiceStoreForTests();
    setTursoClientFactoryForTests();
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_AUTH_TOKEN;
    backing.close();
  }
});
