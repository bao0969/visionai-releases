import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { closeVoiceStoreForTests, getVoiceSettings, saveVoiceSettings } from './voice-store.ts';

test('adds voice tables and columns without disturbing existing search data', () => {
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
    assert.equal(getVoiceSettings('camera-1').enabled, false);
    assert.equal(saveVoiceSettings('camera-1', { enabled: true }).enabled, true);
    closeVoiceStoreForTests();
    const migrated = new Database(filename);
    const tables = migrated.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>;
    assert.ok(tables.some((row) => row.name === 'voice_sessions'));
    assert.ok(tables.some((row) => row.name === 'voice_interactions'));
    const columns = migrated.pragma('table_info(voice_assistant_settings)') as Array<{ name: string }>;
    assert.ok(['enabled', 'activation_mode', 'voice_ptz_enabled', 'updated_at'].every((name) => columns.some((column) => column.name === name)));
    assert.equal(getVoiceSettings('camera-1').voice_ptz_enabled, false);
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
