import assert from 'node:assert/strict';
import test from 'node:test';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from './same-origin.ts';

function headers(values: Record<string, string>) {
  return { get: (name: string) => values[name.toLowerCase()] ?? null };
}

test('accepts a browser posting to the host it loaded from', () => {
  assert.equal(isSameOriginRequest(headers({
    origin: 'https://visionai-vn.vercel.app',
    host: 'visionai-vn.vercel.app',
  })), true);
});

test('port is part of the origin', () => {
  assert.equal(isSameOriginRequest(headers({
    origin: 'http://localhost:3000',
    host: 'localhost:3000',
  })), true);
  assert.equal(isSameOriginRequest(headers({
    origin: 'http://localhost:3000',
    host: 'localhost:4000',
  })), false);
});

test('rejects another site', () => {
  assert.equal(isSameOriginRequest(headers({
    origin: 'https://attacker.example',
    host: 'visionai-vn.vercel.app',
  })), false);
});

test('rejects a lookalike host that only shares a suffix', () => {
  assert.equal(isSameOriginRequest(headers({
    origin: 'https://visionai-vn.vercel.app.attacker.example',
    host: 'visionai-vn.vercel.app',
  })), false);
});

test('a missing Origin is not a same-origin request', () => {
  // A cross-site form post is the case that matters: it reaches the route with
  // no Origin, and treating that as same-origin would remove the whole check.
  assert.equal(isSameOriginRequest(headers({ host: 'visionai-vn.vercel.app' })), false);
  assert.equal(isSameOriginRequest(headers({ origin: 'https://visionai-vn.vercel.app' })), false);
  assert.equal(isSameOriginRequest(headers({})), false);
});

test('an unparseable Origin is rejected rather than passed through', () => {
  for (const origin of ['not a url', '://', 'null', '']) {
    assert.equal(
      isSameOriginRequest(headers({ origin, host: 'visionai-vn.vercel.app' })),
      false,
      `Origin ${JSON.stringify(origin)} phải bị từ chối`,
    );
  }
});

test('the rejection says nothing a CSRF probe could use', () => {
  assert.equal(CROSS_ORIGIN_REJECTION.status, 403);
  assert.deepEqual(Object.keys(CROSS_ORIGIN_REJECTION.body), ['error']);
  assert.equal(CROSS_ORIGIN_REJECTION.headers['Cache-Control'], 'no-store, max-age=0');
});
