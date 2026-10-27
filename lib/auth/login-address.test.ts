import assert from 'node:assert/strict';
import test from 'node:test';
import { loginThrottleKey } from './login-address.ts';

test('IPv4 giữ nguyên từng máy', () => {
  assert.equal(loginThrottleKey('203.0.113.7'), '203.0.113.7');
  assert.notEqual(loginThrottleKey('203.0.113.7'), loginThrottleKey('203.0.113.8'));
});

test('mọi cách viết của cùng một địa chỉ IPv6 dùng chung một khoá', () => {
  const spellings = [
    '2001:db8:1:2::abcd',
    '2001:0db8:0001:0002:0000:0000:0000:abcd',
    '2001:DB8:1:2:0:0:0:ABCD',
    '2001:db8:1:2:0::abcd',
    '2001:db8:1:2::abcd%eth0',
  ];
  for (const spelling of spellings) assert.equal(loginThrottleKey(spelling), '2001:db8:1:2::/64', spelling);
});

test('cả một /64 dùng chung ngân sách, /64 khác thì độc lập', () => {
  const key = loginThrottleKey('2001:db8:1:2::1');
  assert.equal(loginThrottleKey('2001:db8:1:2:ffff:ffff:ffff:ffff'), key);
  assert.equal(loginThrottleKey('2001:db8:1:2:dead:beef:0:1'), key);
  assert.notEqual(loginThrottleKey('2001:db8:1:3::1'), key, '/64 kế bên');
  assert.notEqual(loginThrottleKey('2001:db8:2:2::1'), key);
  assert.equal(loginThrottleKey('::1'), '0:0:0:0::/64');
  assert.equal(loginThrottleKey('fe80::1'), 'fe80:0:0:0::/64');
});

test('IPv6 ánh xạ IPv4 là chính máy IPv4 đó, không phải ngân sách thứ hai', () => {
  assert.equal(loginThrottleKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(loginThrottleKey('::FFFF:203.0.113.7'), '203.0.113.7');
  assert.equal(loginThrottleKey('::ffff:cb00:7107'), '203.0.113.7');
  assert.equal(loginThrottleKey('0:0:0:0:0:ffff:cb00:7107'), '203.0.113.7');
  // Not mapped: a different prefix stays IPv6.
  assert.equal(loginThrottleKey('64:ff9b::203.0.113.7'), '64:ff9b:0:0::/64');
});

test('khoá không phải IP (máy phát triển) giữ nguyên', () => {
  assert.equal(loginThrottleKey('local-development'), 'local-development');
  assert.equal(loginThrottleKey(''), '');
});
