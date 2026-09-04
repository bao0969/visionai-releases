import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeVideoEventStoreForTests } from './event-store.ts';
import { importLegacyAlerts, parseLegacyAlertTime } from './legacy-import.ts';
import { searchVideoEvents } from './search-service.ts';

async function withStore(run: () => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-legacy-import-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests();
  try { await run(); }
  finally {
    await closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const alerts = [
  { id: 'legacy-1', label: 'Phát hiện người trong vùng', level: 'danger', image: 'data:image/jpeg;base64,AA==', time: '13:04:05 27/08/2026' },
  { id: 'legacy-2', label: 'Camera bị che', level: 'warning', time: '13:05:05 27/08/2026' },
] as const;

test('imports well-formed legacy alerts and makes them searchable', () => withStore(async () => {
  const imported = await importLegacyAlerts(alerts);
  assert.deepEqual(imported, { imported: 2, skipped_duplicate: 0, skipped_invalid: 0, total: 2 });
  const search = await searchVideoEvents('tìm người');
  assert.equal(search.totalResults, 1);
  assert.equal(search.results[0]?.source, 'legacy-localstorage');
  assert.equal(search.results[0]?.cameraId, 'legacy');
  assert.equal(search.results[0]?.occurredAt, '2026-08-27T06:04:05.000Z');
}));

test('re-importing identical legacy alerts is idempotent', () => withStore(async () => {
  assert.equal((await importLegacyAlerts(alerts)).imported, 2);
  assert.deepEqual(await importLegacyAlerts(alerts), { imported: 0, skipped_duplicate: 2, skipped_invalid: 0, total: 2 });
}));

test('skips malformed records individually and falls back for a bad timestamp', () => withStore(async () => {
  const fallback = new Date('2026-08-27T10:00:00.000Z');
  const result = await importLegacyAlerts([
    null,
    { id: 'missing-label', level: 'warning', time: '13:04:05 27/08/2026' },
    { id: 'bad-time', label: 'Phát hiện người', level: 'warning', time: 'not-a-date' },
    alerts[1],
  ], fallback);
  assert.deepEqual(result, { imported: 2, skipped_duplicate: 0, skipped_invalid: 2, total: 4 });
  assert.equal((await searchVideoEvents('tìm người')).results[0]?.occurredAt, fallback.toISOString());
}));

test('parses the vi-VN locale timestamp and rejects impossible dates', () => {
  const fallback = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(parseLegacyAlertTime('13:04:05, 27/08/2026', fallback), '2026-08-27T06:04:05.000Z');
  assert.equal(parseLegacyAlertTime('13:04:05 31/02/2026', fallback), fallback.toISOString());
});
