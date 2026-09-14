import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter } from '../db/adapter.ts';
import {
  clearFailures,
  ensureLoginThrottleSchema,
  lockedForSeconds,
  MAX_FAILED_ATTEMPTS,
  LOCKOUT_MILLISECONDS,
  recordFailure,
} from './login-throttle.ts';

/** A real SQLite database, not a fake: the whole point of this module is the SQL
 * doing the counting, so a stub that re-implemented it in JavaScript would test
 * nothing. */
async function database() {
  const adapter = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  await ensureLoginThrottleSchema(adapter);
  return adapter;
}

const NOW = Date.parse('2026-09-14T09:00:00.000Z');

test('khoá sau đúng số lần sai cho phép, và đếm ngược có thật', async () => {
  const db = await database();
  try {
    for (let attempt = 1; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
      const outcome = await recordFailure(db, '203.0.113.7', NOW + attempt);
      assert.equal(outcome.attemptsLeft, MAX_FAILED_ATTEMPTS - attempt);
      assert.equal(outcome.lockedForSeconds, 0, 'chưa đủ số lần thì chưa khoá');
    }

    const locking = await recordFailure(db, '203.0.113.7', NOW + MAX_FAILED_ATTEMPTS);
    assert.equal(locking.attemptsLeft, 0);
    assert.equal(locking.lockedForSeconds, LOCKOUT_MILLISECONDS / 1000);

    assert.equal(await lockedForSeconds(db, '203.0.113.7', NOW + MAX_FAILED_ATTEMPTS), 300);
    assert.equal(
      await lockedForSeconds(db, '203.0.113.7', NOW + MAX_FAILED_ATTEMPTS + LOCKOUT_MILLISECONDS + 1),
      0,
      'hết hạn khoá thì mở lại',
    );
  } finally {
    db.close();
  }
});

test('mỗi địa chỉ có ngân sách riêng', async () => {
  const db = await database();
  try {
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
      await recordFailure(db, '203.0.113.7', NOW + attempt);
    }
    assert.ok(await lockedForSeconds(db, '203.0.113.7', NOW + MAX_FAILED_ATTEMPTS) > 0);
    assert.equal(await lockedForSeconds(db, '198.51.100.9', NOW + MAX_FAILED_ATTEMPTS), 0);
  } finally {
    db.close();
  }
});

test('ngân sách là chung, không phải mỗi instance một bản', async () => {
  const db = await database();
  try {
    // Hai "instance" chỉ là hai lời gọi riêng biệt vào cùng một kho — đúng cái mà
    // Map trong module scope không làm được: ở đó mỗi lambda có bộ đếm riêng nên
    // kẻ tấn công nhận MAX_FAILED_ATTEMPTS nhân với số instance.
    const instanceA = async () => recordFailure(db, '203.0.113.7', NOW);
    const instanceB = async () => recordFailure(db, '203.0.113.7', NOW);
    await instanceA();
    await instanceB();
    await instanceA();
    await instanceB();
    const fifth = await instanceA();
    assert.equal(fifth.attemptsLeft, 0);
    assert.ok(fifth.lockedForSeconds > 0, 'lần thứ 5 phải khoá dù đi qua "hai instance"');
  } finally {
    db.close();
  }
});

test('nhiều lần sai cùng lúc không làm mất lượt đếm', async () => {
  const db = await database();
  try {
    // Đọc-rồi-ghi trong code ứng dụng sẽ mất increment ở đúng tình huống này.
    const outcomes = await Promise.all(
      Array.from({ length: MAX_FAILED_ATTEMPTS }, () => recordFailure(db, '203.0.113.7', NOW)),
    );
    const counted = outcomes.map((outcome) => MAX_FAILED_ATTEMPTS - outcome.attemptsLeft).sort();
    assert.deepEqual(counted, [1, 2, 3, 4, 5], 'mỗi lần sai phải được đếm đúng một lần');
    assert.ok(await lockedForSeconds(db, '203.0.113.7', NOW) > 0);
  } finally {
    db.close();
  }
});

test('cửa sổ đếm đóng lại thì bắt đầu lại từ đầu', async () => {
  const db = await database();
  try {
    const lastFailureAt = NOW + MAX_FAILED_ATTEMPTS - 2;
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS - 1; attempt += 1) {
      await recordFailure(db, '203.0.113.7', NOW + attempt);
    }
    // Cửa sổ tính từ lần sai GẦN NHẤT, không phải từ lần đầu tiên.
    const afterWindow = await recordFailure(db, '203.0.113.7', lastFailureAt + LOCKOUT_MILLISECONDS + 1);
    assert.equal(afterWindow.attemptsLeft, MAX_FAILED_ATTEMPTS - 1);
    assert.equal(afterWindow.lockedForSeconds, 0);
  } finally {
    db.close();
  }
});

test('đăng nhập thành công xoá lịch sử sai và dọn bản ghi đã hết hạn', async () => {
  const db = await database();
  try {
    await recordFailure(db, '203.0.113.7', NOW);
    await recordFailure(db, '198.51.100.9', NOW - LOCKOUT_MILLISECONDS - 60_000);
    await clearFailures(db, '203.0.113.7', NOW);

    const remaining = await db.execute({ sql: 'SELECT address FROM login_attempts' });
    assert.deepEqual(remaining.rows.map((row) => row.address), [], 'cả bản ghi cũ cũng phải được dọn');

    const fresh = await recordFailure(db, '203.0.113.7', NOW + 1);
    assert.equal(fresh.attemptsLeft, MAX_FAILED_ATTEMPTS - 1);
  } finally {
    db.close();
  }
});

test('bản ghi còn trong cửa sổ không bị dọn nhầm', async () => {
  const db = await database();
  try {
    await recordFailure(db, '198.51.100.9', NOW);
    await clearFailures(db, '203.0.113.7', NOW);
    const next = await recordFailure(db, '198.51.100.9', NOW + 1);
    assert.equal(next.attemptsLeft, MAX_FAILED_ATTEMPTS - 2, 'lượt đã đếm phải còn nguyên');
  } finally {
    db.close();
  }
});

test('bộ đếm dự phòng trong tiến trình giữ đúng ngưỡng và cửa sổ', async () => {
  const { createInProcessThrottle } = await import('./login-throttle.ts');
  const throttle = createInProcessThrottle();

  for (let attempt = 1; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
    assert.equal(throttle.recordFailure('203.0.113.7', NOW + attempt).attemptsLeft, MAX_FAILED_ATTEMPTS - attempt);
  }
  const locking = throttle.recordFailure('203.0.113.7', NOW + MAX_FAILED_ATTEMPTS);
  assert.equal(locking.attemptsLeft, 0);
  assert.equal(locking.lockedForSeconds, LOCKOUT_MILLISECONDS / 1000);
  assert.equal(throttle.lockedForSeconds('203.0.113.7', NOW + MAX_FAILED_ATTEMPTS), 300);
  assert.equal(throttle.lockedForSeconds('203.0.113.7', NOW + MAX_FAILED_ATTEMPTS + LOCKOUT_MILLISECONDS + 1), 0);

  throttle.clearFailures('203.0.113.7');
  assert.equal(throttle.recordFailure('203.0.113.7', NOW).attemptsLeft, MAX_FAILED_ATTEMPTS - 1);
});
