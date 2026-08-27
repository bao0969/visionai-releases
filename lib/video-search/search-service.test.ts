import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeVideoEventStoreForTests, insertVideoEvent, listSearchHistory } from './event-store.ts';
import { searchVideoEvents, search_video } from './search-service.ts';

test('searches an isolated SQLite event index and records history', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-video-search-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  closeVideoEventStoreForTests();
  try {
    insertVideoEvent({
      id: 'person-red-gate', cameraId: 'camera-3', cameraName: 'Camera 3 - Cổng', objectType: 'person',
      label: 'Người mặc áo đỏ', attributes: { clothing_color: 'red', count: 3 }, zone: 'Cổng', confidence: 0.92,
      occurredAt: new Date().toISOString(), snapshot: 'data:image/jpeg;base64,AA==',
    });
    insertVideoEvent({
      id: 'white-car', cameraId: 'camera-2', cameraName: 'Camera bãi xe', objectType: 'car',
      label: 'Xe trắng', attributes: { vehicle_color: 'white' }, zone: 'Bãi xe', confidence: 0.85,
      occurredAt: new Date().toISOString(), snapshot: null,
    });

    const people = searchVideoEvents('Tìm người mặc áo đỏ ở cổng');
    assert.equal(people.totalResults, 1);
    assert.equal(people.results[0]?.id, 'person-red-gate');
    const camera = searchVideoEvents('Tìm người ở camera 3');
    assert.equal(camera.results[0]?.cameraId, 'camera-3');
    const counted = searchVideoEvents('Tìm đoạn có 3 người đứng trước cổng');
    assert.equal(counted.totalResults, 1);
    const wrapper = search_video({ query: 'Tìm xe trắng ở bãi xe', camera_id: 'camera-2', limit: 5 });
    assert.equal(wrapper.results[0]?.id, 'white-car');
    assert.equal(listSearchHistory(10).length, 4);
  } finally {
    closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('zero-result search has a stable empty response', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-video-empty-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  closeVideoEventStoreForTests();
  try {
    assert.deepEqual(searchVideoEvents('Tìm xe hôm nay').results, []);
    assert.equal(searchVideoEvents('Tìm xe hôm nay').totalResults, 0);
    assert.doesNotThrow(() => searchVideoEvents(''));
  } finally {
    closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
