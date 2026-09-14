import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearLoginFailures,
  closeLoginThrottleStoreForTests,
  inProcessThrottleAllowed,
  LoginThrottleUnavailableError,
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

test('production KHÔNG được âm thầm hạ cấp xuống bộ đếm trong tiến trình', async () => {
  await withEnvironment(
    // Đúng cấu hình đang chạy: bản deploy Vercel nhưng chưa có thông tin Turso.
    { VERCEL: '1', TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined, VISIONAI_AUTH_DB: ':memory:' },
    async () => {
      const address = '203.0.113.22';
      // Bộ đếm theo từng instance không ép được ngân sách khi có nhiều instance,
      // nên im lặng dùng nó là bỏ hẳn giới hạn mà vẫn trông như còn giới hạn.
      await assert.rejects(loginLockoutSeconds(address), (error: unknown) => {
        assert.ok(error instanceof LoginThrottleUnavailableError);
        assert.match(error.message, /TURSO_DATABASE_URL/);
        return true;
      });
      await assert.rejects(recordLoginFailure(address), LoginThrottleUnavailableError);
    },
  );
});

test('production đặt bằng NODE_ENV cũng không được hạ cấp', async () => {
  await withEnvironment(
    { NODE_ENV: 'production', VERCEL: undefined, TURSO_DATABASE_URL: 'https://x.invalid', TURSO_AUTH_TOKEN: undefined },
    async () => {
      await assert.rejects(recordLoginFailure('203.0.113.44'), LoginThrottleUnavailableError);
    },
  );
});

test('chỉ môi trường phát triển mới được phép đếm trong tiến trình', () => {
  assert.equal(inProcessThrottleAllowed({}), true);
  assert.equal(inProcessThrottleAllowed({ NODE_ENV: 'development' }), true);
  assert.equal(inProcessThrottleAllowed({ NODE_ENV: 'test' }), true);
  assert.equal(inProcessThrottleAllowed({ NODE_ENV: 'production' }), false);
  assert.equal(inProcessThrottleAllowed({ VERCEL: '1' }), false);
});

test('máy phát triển vẫn chặn được bằng bộ đếm trong tiến trình, và nói rõ', async () => {
  await withEnvironment(
    // Không phải production: kho dùng chung hỏng vì nửa cấu hình Turso.
    { NODE_ENV: undefined, VERCEL: undefined, TURSO_DATABASE_URL: 'https://x.invalid', TURSO_AUTH_TOKEN: undefined },
    async () => {
      const address = '203.0.113.55';
      let last = await recordLoginFailure(address);
      assert.equal(last.scope, 'in-process', 'phải khai báo rõ là phạm vi tiến trình');
      for (let attempt = 1; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
        last = await recordLoginFailure(address);
      }
      assert.equal(last.attemptsLeft, 0);
      assert.ok(last.lockedForSeconds > 0);
      assert.ok(await loginLockoutSeconds(address) > 0);
    },
  );
});

test('đăng nhập đúng vẫn được vào kể cả khi kho dùng chung hỏng', async () => {
  await withEnvironment(
    { VERCEL: '1', TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined, VISIONAI_AUTH_DB: ':memory:' },
    async () => {
      // Xoá lịch sử sai không phải là một biện pháp kiểm soát. Người dùng đã
      // chứng minh được mật khẩu đúng, nên chặn họ lại ở bước dọn dẹp là khoá
      // nhầm đúng người đáng được vào; bản ghi còn lại tự hết hạn.
      await assert.doesNotReject(clearLoginFailures('203.0.113.33'));
    },
  );
});
