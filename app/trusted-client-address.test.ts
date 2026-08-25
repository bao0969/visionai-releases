import assert from 'node:assert/strict';
import test from 'node:test';
import { trustedClientAddress } from './trusted-client-address.ts';

const headers = (values: Record<string, string>) => new Headers(values);

test('Vercel only accepts its platform-owned single IP header', () => {
  assert.deepEqual(
    trustedClientAddress(headers({ 'x-vercel-forwarded-for': '203.0.113.8' }), { VERCEL: '1', NODE_ENV: 'production' }),
    { trusted: true, address: '203.0.113.8' },
  );
  assert.equal(
    trustedClientAddress(headers({ 'x-forwarded-for': '203.0.113.9' }), { VERCEL: '1', NODE_ENV: 'production' }).trusted,
    false,
  );
  assert.equal(
    trustedClientAddress(headers({ 'x-vercel-forwarded-for': '203.0.113.8, 203.0.113.9' }), { VERCEL: '1' }).trusted,
    false,
  );
});

test('Cloudflare uses CF-Connecting-IP only when explicitly trusted', () => {
  assert.deepEqual(
    trustedClientAddress(headers({ 'cf-connecting-ip': '2001:db8::7' }), { CF_PAGES: '1', NODE_ENV: 'production' }),
    { trusted: true, address: '2001:db8::7' },
  );
  assert.equal(
    trustedClientAddress(headers({ 'cf-connecting-ip': '203.0.113.1' }), { NODE_ENV: 'production' }).trusted,
    false,
  );
});

test('unknown production hosts fail closed while development gets a stable sentinel', () => {
  assert.equal(trustedClientAddress(headers({}), { NODE_ENV: 'production' }).trusted, false);
  assert.deepEqual(
    trustedClientAddress(headers({ 'x-forwarded-for': '198.51.100.2' }), { NODE_ENV: 'development' }),
    { trusted: true, address: 'local-development' },
  );
});
