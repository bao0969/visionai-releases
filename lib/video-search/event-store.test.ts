import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeVideoEventStoreForTests, insertVideoEvent, queryVideoEvents } from './event-store.ts';

function withStore(run: () => void) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-event-store-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  closeVideoEventStoreForTests();
  try { run(); }
  finally {
    closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function event(overrides: Partial<Parameters<typeof insertVideoEvent>[0]> = {}) {
  return {
    cameraId: 'camera-1', cameraName: 'Camera 1', objectType: 'person', label: 'Người',
    attributes: {}, zone: 'Cổng', confidence: 0.7, occurredAt: '2026-08-27T08:00:00.000Z', snapshot: null,
    ...overrides,
  };
}

test('deduplicates the same camera, object type, and non-empty zone within the window', () => withStore(() => {
  const first = insertVideoEvent(event({ id: 'first' }));
  const second = insertVideoEvent(event({ id: 'second', occurredAt: '2026-08-27T08:00:09.000Z', confidence: 0.9 }));
  assert.equal(second?.id, first?.id);
  assert.equal(second?.confidence, 0.9);
  assert.equal(queryVideoEvents().length, 1);
}));

test('keeps matching object types from different cameras separate', () => withStore(() => {
  insertVideoEvent(event({ id: 'first' }));
  insertVideoEvent(event({ id: 'second', cameraId: 'camera-2', occurredAt: '2026-08-27T08:00:05.000Z' }));
  assert.equal(queryVideoEvents().length, 2);
}));

test('keeps matching camera and object events outside the window separate', () => withStore(() => {
  insertVideoEvent(event({ id: 'first' }));
  insertVideoEvent(event({ id: 'second', occurredAt: '2026-08-27T08:00:11.000Z' }));
  assert.equal(queryVideoEvents().length, 2);
}));

test('keeps different non-empty zones separate', () => withStore(() => {
  insertVideoEvent(event({ id: 'first' }));
  insertVideoEvent(event({ id: 'second', zone: 'Cửa sau', occurredAt: '2026-08-27T08:00:05.000Z' }));
  assert.equal(queryVideoEvents().length, 2);
}));

test('track IDs take priority over the camera, object, and zone heuristic', () => withStore(() => {
  insertVideoEvent(event({ id: 'first', attributes: { track_id: 'track-1' } }));
  insertVideoEvent(event({ id: 'second', attributes: { track_id: 'track-2' }, occurredAt: '2026-08-27T08:00:05.000Z' }));
  const duplicate = insertVideoEvent(event({ id: 'third', objectType: 'car', zone: 'Bãi xe', attributes: { track_id: 'track-1' }, occurredAt: '2026-08-27T08:00:06.000Z' }));
  assert.equal(duplicate?.id, 'first');
  assert.equal(queryVideoEvents().length, 2);
}));
