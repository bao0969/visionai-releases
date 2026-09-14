import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearLoginFailures,
  closeLoginThrottleStoreForTests,
  loginLockoutSeconds,
  recordLoginFailure,
} from './login-throttle-store.ts';
import { MAX_FAILED_ATTEMPTS } from './login-throttle.ts';

// Each test uses its own address: the in-process fallback is module state that
// closeLoginThrottleStoreForTests() cannot reach, and sharing an address between
// tests would make one test's failures count against another's.
function withEnvironment(overrides: Record<string, string | undefined>, body: () => Promise<void>) {
  const original = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  Object.entries(overrides).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  closeLoginThrottleStoreForTests();
  return body().finally(() => {
    closeLoginThrottleStoreForTests();
    Object.entries(original).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  });
}

test('kho dùng chung sẵn sàng thì đếm ở đó và nói rõ là dùng chung', async () => {
  await withEnvironment(
    { VISIONAI_AUTH_DB: ':memory:', VERCEL: undefined, TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined },
    async () => {
      const address = '203.0.113.11';
      const first = await recordLoginFailure(address);
      assert.equal(first.scope, 'shared');
      assert.equal(first.attemptsLeft, MAX_FAILED_ATTEMPTS - 1);

      for (let attempt = 1; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
        await recordLoginFailure(address);
      }
      assert.ok(await loginLockoutSeconds(address) > 0);

      await clearLoginFailures(address);
      assert.equal(await loginLockoutSeconds(address), 0, 'đăng nhập đúng thì mở khoá');
    },
  );
});

test('kho dùng chung hỏng thì vẫn chặn, nhưng khai báo là bộ đếm trong tiến trình', async () => {
  await withEnvironment(
    // Đúng cấu hình đang lỗi trên Vercel: là bản deploy serverless nhưng không có
    // thông tin Turso, nên createDatabaseAdapter() ném lỗi.
    { VERCEL: '1', TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined, VISIONAI_AUTH_DB: ':memory:' },
    async () => {
      const address = '203.0.113.22';
      let last = await recordLoginFailure(address);
      assert.equal(last.scope, 'in-process', 'phải nói thật là đang chạy ở chế độ suy giảm');
      assert.equal(last.attemptsLeft, MAX_FAILED_ATTEMPTS - 1);

      for (let attempt = 1; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
        last = await recordLoginFailure(address);
      }
      // Suy giảm phạm vi, không phải tắt bảo vệ: mất kho dùng chung mà bỏ luôn
      // giới hạn thì còn tệ hơn giới hạn tính theo từng instance.
      assert.equal(last.attemptsLeft, 0);
      assert.ok(last.lockedForSeconds > 0);
      assert.ok(await loginLockoutSeconds(address) > 0);
    },
  );
});

test('đăng nhập thành công lúc kho hỏng vẫn không ném lỗi ra ngoài', async () => {
  await withEnvironment(
    { VERCEL: '1', TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined, VISIONAI_AUTH_DB: ':memory:' },
    async () => {
      const address = '203.0.113.33';
      await recordLoginFailure(address);
      await clearLoginFailures(address);
      assert.equal(await loginLockoutSeconds(address), 0);
    },
  );
});
