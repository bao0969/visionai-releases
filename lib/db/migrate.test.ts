import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabaseAdapter, type DatabaseAdapter } from './adapter.ts';
import { addColumnIfMissing, tableColumns } from './migrate.ts';

/** A real file database, opened twice. Two connections to one file is what two
 * serverless instances against one Turso database are: separate processes with
 * no shared memory, only the schema between them. A single in-memory database
 * could not express the race at all. */
async function twoInstances(run: (a: DatabaseAdapter, b: DatabaseAdapter) => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-migrate-'));
  const filename = path.join(directory, 'schema.db');
  const a = createDatabaseAdapter({ localFilename: filename, environment: {} });
  const b = createDatabaseAdapter({ localFilename: filename, environment: {} });
  await a.execute({ sql: 'CREATE TABLE IF NOT EXISTS things (id TEXT PRIMARY KEY)' });
  try {
    await run(a, b);
  } finally {
    a.close();
    b.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('cả hai instance cùng đọc schema cũ rồi cùng ALTER: cả hai đều thành công', () => twoInstances(async (a, b) => {
  // Đúng kịch bản đã gây lỗi trên Vercel:
  //   A đọc schema cũ
  //   B đọc schema cũ
  //   A ALTER TABLE thành công
  //   B ALTER TABLE nhận duplicate-column
  assert.equal((await tableColumns(a, 'things')).has('note'), false);
  assert.equal((await tableColumns(b, 'things')).has('note'), false);

  const addedByA = await addColumnIfMissing(a, 'things', 'note', 'TEXT');
  // B không được ném lỗi cho một migration mà peer đã hoàn tất.
  const addedByB = await addColumnIfMissing(b, 'things', 'note', 'TEXT');

  assert.equal(addedByA, true, 'A là bên thực sự thêm cột');
  assert.equal(addedByB, false, 'B thấy cột đã có và coi như xong');
  assert.equal((await tableColumns(a, 'things')).has('note'), true, 'schema hợp lệ sau cả hai lần khởi tạo');
}));

test('hai lần ALTER song song không làm hỏng lần khởi tạo nào', () => twoInstances(async (a, b) => {
  const [addedByA, addedByB] = await Promise.all([
    addColumnIfMissing(a, 'things', 'note', 'TEXT'),
    addColumnIfMissing(b, 'things', 'note', 'TEXT'),
  ]);
  // Đúng một bên thêm được; bên kia không được coi là thất bại.
  assert.deepEqual([addedByA, addedByB].filter(Boolean).length, 1);
  assert.equal((await tableColumns(a, 'things')).has('note'), true);
}));

test('gọi lại nhiều lần là idempotent', () => twoInstances(async (a) => {
  assert.equal(await addColumnIfMissing(a, 'things', 'note', 'TEXT'), true);
  assert.equal(await addColumnIfMissing(a, 'things', 'note', 'TEXT'), false);
  assert.equal(await addColumnIfMissing(a, 'things', 'note', 'TEXT'), false);
}));

test('lỗi SQL thật vẫn được ném ra, không bị nuốt như lỗi tranh chấp', () => twoInstances(async (a) => {
  // Bảng không tồn tại: ALTER hỏng, và đọc lại schema cũng không thấy cột. Đây
  // là lỗi thật, không phải bên kia thắng cuộc đua.
  await assert.rejects(
    addColumnIfMissing(a, 'no_such_table', 'note', 'TEXT'),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /no_such_table/i);
      return true;
    },
  );
}));

test('định nghĩa cột sai vẫn là lỗi, không im lặng bỏ qua', () => twoInstances(async (a) => {
  await assert.rejects(addColumnIfMissing(a, 'things', 'note', 'NOT A TYPE ('));
  assert.equal((await tableColumns(a, 'things')).has('note'), false, 'không được ghi nhận là đã thêm');
}));

test('tên bảng hoặc cột không hợp lệ bị từ chối trước khi chạm vào SQL', () => twoInstances(async (a) => {
  await assert.rejects(addColumnIfMissing(a, 'things; DROP TABLE things', 'note', 'TEXT'), /không hợp lệ/);
  await assert.rejects(addColumnIfMissing(a, 'things', 'note TEXT, extra', 'TEXT'), /không hợp lệ/);
  // Bảng vẫn còn nguyên.
  assert.equal((await tableColumns(a, 'things')).has('id'), true);
}));
