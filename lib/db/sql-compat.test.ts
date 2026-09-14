import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter } from './adapter.ts';
import {
  dropProbeTable,
  PROBE_TABLE,
  runCompatibilityChecks,
  SQL_COMPATIBILITY_CHECKS,
} from './sql-compat.ts';

/**
 * SQLite is the reference. Everything in the application was written against it,
 * so every compatibility check must pass here — a check that fails on SQLite is
 * a wrong check, and a wrong check is worse than no check: it would either fail
 * a perfectly good Turso database or pass a broken one.
 */
function database() {
  return createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
}

test('mọi phép kiểm tương thích đều đạt trên SQLite, vốn là bản tham chiếu', async () => {
  const db = database();
  try {
    const results = await runCompatibilityChecks(db);
    const failed = results.filter((result) => !result.ok);
    assert.deepEqual(
      failed.map((result) => `${result.check.name}: ${result.ok ? '' : result.reason}`),
      [],
    );
    assert.equal(results.length, SQL_COMPATIBILITY_CHECKS.length);
  } finally {
    db.close();
  }
});

test('chạy lại nhiều lần vẫn đạt, vì doctor có thể được chạy nhiều lần', async () => {
  const db = database();
  try {
    await runCompatibilityChecks(db);
    const second = await runCompatibilityChecks(db);
    assert.deepEqual(second.filter((result) => !result.ok), []);
  } finally {
    db.close();
  }
});

test('một phép kiểm hỏng được báo cáo, không làm hỏng cả lượt chạy', async () => {
  const db = database();
  try {
    const results = await runCompatibilityChecks(db, [
      ...SQL_COMPATIBILITY_CHECKS.slice(0, 1),
      {
        name: 'phép kiểm cố tình hỏng',
        feature: 'không có thật',
        run: async () => { throw new Error('cú pháp không được hỗ trợ'); },
      },
    ]);
    assert.equal(results.length, 2);
    assert.equal(results[0].ok, true, 'phép kiểm trước đó vẫn được chạy và báo kết quả');
    assert.equal(results[1].ok, false);
    assert.equal(results[1].ok === false ? results[1].reason : '', 'cú pháp không được hỗ trợ');
  } finally {
    db.close();
  }
});

test('mỗi phép kiểm nói rõ tính năng nào hỏng nếu nó thất bại', () => {
  for (const check of SQL_COMPATIBILITY_CHECKS) {
    // Một kết quả "không hỗ trợ" mà không nói mất gì thì người đọc vẫn phải tự
    // tra ngược lại vào mã nguồn mới quyết định được.
    assert.ok(check.feature.length > 0, `${check.name} chưa nêu tính năng bị ảnh hưởng`);
    assert.ok(check.name.length > 0);
  }
});

test('dọn dẹp xoá đúng bảng tạm', async () => {
  const db = database();
  try {
    await runCompatibilityChecks(db);
    assert.equal(await dropProbeTable(db), true);
    const remaining = await db.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      args: [PROBE_TABLE],
    });
    assert.equal(remaining.rows.length, 0, 'bảng tạm phải được dọn sau khi kiểm tra xong');
  } finally {
    db.close();
  }
});
