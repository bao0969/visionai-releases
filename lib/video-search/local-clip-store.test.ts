import assert from 'node:assert/strict';
import test from 'node:test';
import { boundLocalClipMetadata, type LocalClipMetadata } from './local-clip-store.ts';

function clip(id: string, createdAt: number, byteLength = 10): LocalClipMetadata {
  return { id, createdAt, byteLength, startMs: 0, endMs: 1_000 };
}

test('kho cục bộ giữ mới nhất trước và chặn theo số lượng', () => {
  const result = boundLocalClipMetadata([
    clip('old', 1), clip('newest', 3), clip('middle', 2),
  ], { maxEntries: 2, maxBytes: 1_000 });
  assert.deepEqual(result.map((entry) => entry.id), ['newest', 'middle']);
});

test('kho cục bộ chặn theo tổng byte chứ không chỉ số lượng', () => {
  const result = boundLocalClipMetadata([
    clip('newest', 3, 20), clip('middle', 2, 20), clip('old', 1, 20),
  ], { maxEntries: 10, maxBytes: 35 });
  assert.deepEqual(result.map((entry) => entry.id), ['newest']);
});

test('clip mới nhất luôn được giữ kể cả khi một mình vượt trần', () => {
  const result = boundLocalClipMetadata([
    clip('newest', 3, 5_000), clip('old', 1, 5),
  ], { maxEntries: 5, maxBytes: 100 });
  assert.deepEqual(result.map((entry) => entry.id), ['newest']);
});

test('đầu vào không bị sửa thứ tự khi tính retention', () => {
  const entries = [clip('a', 1), clip('b', 2)];
  boundLocalClipMetadata(entries, { maxEntries: 1, maxBytes: 1_000 });
  assert.deepEqual(entries.map((entry) => entry.id), ['a', 'b']);
});
