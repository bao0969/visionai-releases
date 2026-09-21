import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import Database from 'better-sqlite3';

test('backup verifier checks integrity, table presence, counts and checksum', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'visionai-backup-test-'));
  const filename = path.join(directory, 'snapshot.db');
  const database = new Database(filename);
  database.exec(`
    CREATE TABLE alerts (id TEXT PRIMARY KEY);
    CREATE TABLE video_events (id TEXT PRIMARY KEY);
    INSERT INTO alerts (id) VALUES ('one');
  `);
  database.close();

  try {
    const verified = spawnSync(process.execPath, [
      'scripts/verify-sqlite-backup.mjs', filename, '--require', 'alerts,video_events',
    ], { cwd: process.cwd(), encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    const report = JSON.parse(verified.stdout) as {
      ok: boolean; sha256: string; rows: Record<string, number>;
    };
    assert.equal(report.ok, true);
    assert.match(report.sha256, /^[a-f0-9]{64}$/);
    assert.equal(report.rows.alerts, 1);
    assert.equal(report.rows.video_events, 0);

    const missing = spawnSync(process.execPath, [
      'scripts/verify-sqlite-backup.mjs', filename, '--require', 'alerts,runtime_telemetry',
    ], { cwd: process.cwd(), encoding: 'utf8' });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Missing required tables/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
