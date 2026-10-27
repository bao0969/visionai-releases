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

async function lockFrom(addresses: readonly string[]) {
  for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
    await recordLoginFailure(addresses[attempt % addresses.length]);
  }
}

test('IPv6: cả /64 dùng chung một lần khoá, ở cả tra cứu, ghi và xoá (kho dùng chung)', async () => {
  await withEnvironment(
    { VISIONAI_AUTH_DB: ':memory:', VERCEL: undefined, TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined },
    async () => {
      // Five different hosts of one /64, each written differently.
      await lockFrom([
        '2001:db8:a1:1::1',
        '2001:0db8:00a1:0001:0000:0000:0000:0002',
        '2001:DB8:A1:1::3',
        '2001:db8:a1:1:ffff::4',
        '2001:db8:a1:1:0:0:0:5',
      ]);
      assert.ok(await loginLockoutSeconds('2001:db8:a1:1:abcd::99') > 0, 'máy khác cùng /64 cũng bị khoá');
      assert.equal(await loginLockoutSeconds('2001:db8:a1:2::1'), 0, '/64 kế bên độc lập');

      await clearLoginFailures('2001:0db8:00a1:0001::7');
      assert.equal(await loginLockoutSeconds('2001:db8:a1:1::1'), 0, 'xoá bằng cách viết khác vẫn đúng hàng');
    },
  );
});

test('IPv6 ánh xạ IPv4 tiêu cùng ngân sách với IPv4 đó (kho dùng chung)', async () => {
  await withEnvironment(
    { VISIONAI_AUTH_DB: ':memory:', VERCEL: undefined, TURSO_DATABASE_URL: undefined, TURSO_AUTH_TOKEN: undefined },
    async () => {
      await lockFrom(['203.0.113.66', '::ffff:203.0.113.66', '::ffff:cb00:7142']);
      assert.ok(await loginLockoutSeconds('203.0.113.66') > 0);
      assert.ok(await loginLockoutSeconds('::FFFF:203.0.113.66') > 0);
      assert.equal(await loginLockoutSeconds('203.0.113.67'), 0);
    },
  );
});

test('bộ đếm trong tiến trình (chỉ khi phát triển) cũng gộp theo /64', async () => {
  await withEnvironment(
    { NODE_ENV: undefined, VERCEL: undefined, TURSO_DATABASE_URL: 'https://x.invalid', TURSO_AUTH_TOKEN: undefined },
    async () => {
      await lockFrom(['2001:db8:b2:1::1', '2001:db8:b2:1::2']);
      const answer = await recordLoginFailure('2001:db8:b2:1::3');
      assert.equal(answer.scope, 'in-process');
      assert.ok(await loginLockoutSeconds('2001:0db8:00b2:0001::9') > 0);
      assert.equal(await loginLockoutSeconds('2001:db8:b2:2::1'), 0);
      await clearLoginFailures('2001:db8:b2:1::ffff');
      assert.equal(await loginLockoutSeconds('2001:db8:b2:1::1'), 0);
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
