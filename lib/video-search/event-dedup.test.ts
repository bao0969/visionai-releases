import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  closeVideoEventStoreForTests,
  dedupKeysFor,
  insertVideoEvent,
  queryVideoEvents,
  videoEventDedupKey,
} from './event-store.ts';

const OCCURRED_AT = '2026-08-27T08:00:00.000Z';
const OCCURRED_AT_MS = Date.parse(OCCURRED_AT);

function sighting(overrides: Record<string, unknown> = {}) {
  return {
    cameraId: 'camera-1',
    cameraName: 'Camera 1',
    objectType: 'person',
    label: 'Người',
    attributes: {} as Record<string, string | number | boolean | null>,
    zone: 'Cổng',
    confidence: 0.7,
    occurredAt: OCCURRED_AT,
    snapshot: null,
    ...overrides,
  };
}

/**
 * A second copy of the store module, backed by the same database file.
 *
 * Node keys the module cache on the specifier, so the query string produces a
 * module with its own `unsourcedInsertQueues` and its own connection — which is
 * exactly what a second serverless instance is. Importing the same specifier
 * twice would share the in-process queue and prove nothing.
 */
async function secondInstance() {
  // Assembled at runtime: a literal would make TypeScript try to resolve
  // './event-store.ts?instance=2' as a module path, which it is not — the query
  // string exists only to give Node a second cache entry.
  const specifier = ['./event-store.ts', '?instance=2'].join('');
  return import(specifier) as Promise<typeof import('./event-store.ts')>;
}

async function withSharedDatabase(run: (other: typeof import('./event-store.ts')) => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-event-dedup-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  const other = await secondInstance();
  await closeVideoEventStoreForTests();
  await other.closeVideoEventStoreForTests();
  try {
    await run(other);
  } finally {
    await closeVideoEventStoreForTests();
    await other.closeVideoEventStoreForTests();
    delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('hai instance suy ra cùng một khoá cho cùng một lần nhìn thấy', () => {
  const key = videoEventDedupKey(sighting(), OCCURRED_AT_MS, 10);
  assert.equal(videoEventDedupKey(sighting(), OCCURRED_AT_MS, 10), key);
  // Trong cùng một bucket thì lệch vài giây vẫn ra cùng khoá.
  assert.equal(videoEventDedupKey(sighting(), OCCURRED_AT_MS + 1_500, 10), key);
});

test('khoá tách theo camera, theo track và theo vùng', () => {
  const base = videoEventDedupKey(sighting(), OCCURRED_AT_MS, 10);
  assert.notEqual(videoEventDedupKey(sighting({ cameraId: 'camera-2' }), OCCURRED_AT_MS, 10), base);
  assert.notEqual(videoEventDedupKey(sighting({ zone: 'Cửa sau' }), OCCURRED_AT_MS, 10), base);
  assert.notEqual(videoEventDedupKey(sighting({ objectType: 'car' }), OCCURRED_AT_MS, 10), base);

  // track_id có thì nó quyết định danh tính, vùng không còn tách nữa.
  const tracked = videoEventDedupKey(sighting({ attributes: { track_id: 'track-1' } }), OCCURRED_AT_MS, 10);
  assert.equal(
    videoEventDedupKey(sighting({ attributes: { track_id: 'track-1' }, zone: 'Cửa sau' }), OCCURRED_AT_MS, 10),
    tracked,
  );
  assert.notEqual(
    videoEventDedupKey(sighting({ attributes: { track_id: 'track-2' } }), OCCURRED_AT_MS, 10),
    tracked,
  );
});

test('bucket trước được tra cứu để phủ trường hợp nằm sát mép', () => {
  const keys = dedupKeysFor(sighting(), OCCURRED_AT_MS, 10);
  assert.notEqual(keys.current, keys.previous);
  assert.equal(keys.previous, videoEventDedupKey(sighting(), OCCURRED_AT_MS - 10_000, 10));
});

test('hai instance ghi cùng một lần nhìn thấy chỉ tạo một sự kiện', () => withSharedDatabase(async (other) => {
  // Đây chính là thứ hàng đợi trong tiến trình không làm được: mỗi lambda có
  // hàng đợi riêng, nên cả hai cùng đọc, cùng trượt, rồi cùng ghi.
  const first = await insertVideoEvent(sighting());
  const second = await other.insertVideoEvent(sighting({ occurredAt: '2026-08-27T08:00:03.000Z' }));

  assert.ok(first);
  assert.ok(second);
  assert.equal(second.id, first.id, 'instance thứ hai phải gộp vào sự kiện đã có');
  assert.equal((await queryVideoEvents()).length, 1);
}));

test('gộp giữa hai instance giữ lại bằng chứng mạnh hơn', () => withSharedDatabase(async (other) => {
  await insertVideoEvent(sighting({ confidence: 0.4, snapshot: 'data:image/jpeg;base64,weak' }));
  const merged = await other.insertVideoEvent(sighting({
    occurredAt: '2026-08-27T08:00:04.000Z',
    confidence: 0.9,
    snapshot: 'data:image/jpeg;base64,strong',
  }));

  assert.ok(merged);
  assert.equal(merged.confidence, 0.9);
  assert.equal(merged.snapshot, 'data:image/jpeg;base64,strong');
  assert.equal(merged.occurredAt, '2026-08-27T08:00:04.000Z');
  assert.equal((await queryVideoEvents()).length, 1);
}));

test('bằng chứng yếu hơn từ instance khác không ghi đè bằng chứng mạnh', () => withSharedDatabase(async (other) => {
  await insertVideoEvent(sighting({ confidence: 0.9, snapshot: 'data:image/jpeg;base64,strong' }));
  const merged = await other.insertVideoEvent(sighting({
    occurredAt: '2026-08-27T08:00:04.000Z',
    confidence: 0.2,
    snapshot: 'data:image/jpeg;base64,weak',
  }));

  assert.ok(merged);
  assert.equal(merged.confidence, 0.9);
  assert.equal(merged.snapshot, 'data:image/jpeg;base64,strong');
  assert.equal((await queryVideoEvents()).length, 1);
}));

test('hai lần nhìn thấy khác nhau vẫn là hai sự kiện dù đi qua hai instance', () => withSharedDatabase(async (other) => {
  await insertVideoEvent(sighting());
  // Ngoài cửa sổ dedup.
  await other.insertVideoEvent(sighting({ occurredAt: '2026-08-27T08:00:11.000Z' }));
  // Camera khác.
  await other.insertVideoEvent(sighting({ cameraId: 'camera-2' }));

  assert.equal((await queryVideoEvents()).length, 3);
}));

test('hai instance ghi đồng thời vẫn chỉ còn một hàng', () => withSharedDatabase(async (other) => {
  // Không có hàng đợi nào bắc cầu giữa hai instance, nên đây là đúng cuộc đua
  // mà ràng buộc UNIQUE trên dedup_key phải giải quyết.
  const [a, b] = await Promise.all([
    insertVideoEvent(sighting()),
    other.insertVideoEvent(sighting({ occurredAt: '2026-08-27T08:00:01.000Z' })),
  ]);

  assert.ok(a);
  assert.ok(b);
  assert.equal((await queryVideoEvents()).length, 1, 'một lần nhìn thấy là một sự kiện, không phải hai cảnh báo');
}));
