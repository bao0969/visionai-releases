import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  closeVideoEventStoreForTests,
  getSnapshotMaxBytes,
  insertSearchHistory,
  insertVideoEvent,
  listSearchHistory,
  queryVideoEvents,
  snapshotWithinLimit,
} from './event-store.ts';

const LIMITS = {
  VIDEO_EVENT_LIMIT: '5',
  VIDEO_EVENT_SNAPSHOT_LIMIT: '2',
  SEARCH_HISTORY_LIMIT: '3',
  VIDEO_EVENT_SNAPSHOT_MAX_BYTES: '128',
} as const;

async function withStore(run: () => Promise<void>, limits: Record<string, string> = LIMITS) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-retention-'));
  const original = Object.fromEntries(Object.keys(limits).map((key) => [key, process.env[key]]));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  Object.entries(limits).forEach(([key, value]) => { process.env[key] = value; });
  await closeVideoEventStoreForTests();
  try {
    await run();
  } finally {
    await closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    Object.entries(original).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Distinct sightings: a different second and a different track, so dedup does
 * not fold them together and the retention limits are what is being measured. */
function sighting(index: number, snapshot: string | null = null) {
  const occurredAt = new Date(Date.parse('2026-08-27T08:00:00.000Z') + index * 60_000).toISOString();
  return {
    cameraId: 'camera-1',
    cameraName: 'Camera 1',
    objectType: 'person',
    label: `Người ${index}`,
    attributes: { track_id: `track-${index}` } as Record<string, string | number | boolean | null>,
    zone: 'Cổng',
    confidence: 0.7,
    occurredAt,
    snapshot,
  };
}

const image = (size: number) => `data:image/jpeg;base64,${'A'.repeat(size)}`;

test('số sự kiện bị chặn trần, giữ lại các sự kiện mới nhất', () => withStore(async () => {
  for (let index = 0; index < 8; index += 1) await insertVideoEvent(sighting(index));

  const events = await queryVideoEvents({ limit: 100 });
  assert.equal(events.length, 5, 'chỉ giữ đúng trần đã đặt');
  // Mới nhất là index 7; cũ nhất còn lại phải là index 3.
  const labels = events.map((event) => event.label).sort();
  assert.deepEqual(labels, ['Người 3', 'Người 4', 'Người 5', 'Người 6', 'Người 7']);
}));

test('ảnh bằng chứng bị bỏ trước khi sự kiện bị xoá', () => withStore(async () => {
  for (let index = 0; index < 5; index += 1) await insertVideoEvent(sighting(index, image(32)));

  const events = await queryVideoEvents({ limit: 100 });
  assert.equal(events.length, 5, 'chưa chạm trần số sự kiện');
  const withSnapshot = events.filter((event) => event.snapshot).map((event) => event.label).sort();
  // Bản ghi của chuyện đã xảy ra vẫn còn nguyên; chỉ ảnh của những lần cũ mất đi.
  assert.deepEqual(withSnapshot, ['Người 3', 'Người 4']);
}));

test('ảnh vượt trần kích thước bị bỏ, nhưng sự kiện vẫn được ghi', () => withStore(async () => {
  const stored = await insertVideoEvent(sighting(0, image(4_096)));

  assert.ok(stored, 'sự kiện vẫn phải được ghi lại');
  assert.equal(stored.snapshot, null, 'ảnh quá lớn không được đưa vào hàng dữ liệu');
  assert.equal(stored.label, 'Người 0');

  const events = await queryVideoEvents({ limit: 100 });
  assert.equal(events.length, 1);
  assert.equal(events[0].snapshot, null);
}));

test('ảnh trong giới hạn vẫn được giữ nguyên', () => withStore(async () => {
  const small = image(32);
  const stored = await insertVideoEvent(sighting(0, small));
  assert.ok(stored);
  assert.equal(stored.snapshot, small);
}));

test('snapshotWithinLimit đo theo byte thật, không phải số ký tự', () => {
  assert.equal(snapshotWithinLimit(null, 100), null);
  assert.equal(snapshotWithinLimit('abc', 100), 'abc');
  assert.equal(snapshotWithinLimit('a'.repeat(101), 100), null);
  // Chữ có dấu chiếm nhiều byte hơn số ký tự.
  assert.equal(snapshotWithinLimit('đ'.repeat(40), 60), null);
});

test('lịch sử tìm kiếm cũng bị chặn trần', () => withStore(async () => {
  for (let index = 0; index < 6; index += 1) {
    await insertSearchHistory(`truy vấn ${index}`, { index }, index);
  }
  const history = await listSearchHistory(100);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map((item) => item.query), ['truy vấn 5', 'truy vấn 4', 'truy vấn 3']);
}));

test('mặc định đủ rộng để không làm phiền một triển khai nhỏ', () => {
  // Không đặt biến môi trường nào thì trần ảnh phải rộng hơn một JPEG 720p.
  const original = process.env.VIDEO_EVENT_SNAPSHOT_MAX_BYTES;
  delete process.env.VIDEO_EVENT_SNAPSHOT_MAX_BYTES;
  try {
    assert.ok(getSnapshotMaxBytes() >= 256 * 1024);
  } finally {
    if (original === undefined) delete process.env.VIDEO_EVENT_SNAPSHOT_MAX_BYTES;
    else process.env.VIDEO_EVENT_SNAPSHOT_MAX_BYTES = original;
  }
});
