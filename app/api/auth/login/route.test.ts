import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { closeLoginThrottleStoreForTests } from '../../../../lib/auth/login-throttle-store.ts';
import { MAX_FAILED_ATTEMPTS } from '../../../../lib/auth/login-throttle.ts';
import { POST } from './route.ts';

// randomBytes' ambient type differs between runtimes; normalize to Buffer before encoding.
const PASSWORD = Buffer.from(randomBytes(12)).toString('base64url');

function login(password: string) {
  const body = JSON.stringify({ password });
  return new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)) }),
    body,
  });
}

async function withEnvironment(run: () => Promise<void>) {
  const keys = ['VISIONAI_PASSWORD_HASH', 'VISIONAI_SESSION_SECRET', 'VISIONAI_AUTH_DB', 'VERCEL', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const salt = Buffer.from(randomBytes(16));
  process.env.VISIONAI_PASSWORD_HASH = `pbkdf2-sha256:210000:${salt.toString('base64url')}:${Buffer.from(pbkdf2Sync(PASSWORD, salt, 210_000, 32, 'sha256')).toString('base64url')}`;
  process.env.VISIONAI_SESSION_SECRET = 'login-route-test-session-secret-value';
  process.env.VISIONAI_AUTH_DB = ':memory:';
  for (const key of ['VERCEL', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN']) delete process.env[key];
  closeLoginThrottleStoreForTests();
  try {
    await run();
  } finally {
    closeLoginThrottleStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('a concurrent burst cannot check more passwords than the attempt budget', async () => {
  await withEnvironment(async () => {
    const guesses = [...Array.from({ length: 11 }, (_, i) => `wrong-${i}`), PASSWORD];
    const responses = await Promise.all(guesses.map(guess => POST(login(guess))));
    const statuses = responses.map(r => r.status);
    assert.equal(statuses.filter(s => s === 200).length, 0, `the correct password at position 12 got in: ${statuses}`);
    assert.equal(statuses.filter(s => s === 401 || s === 429).length, guesses.length);
    // Only the first MAX_FAILED_ATTEMPTS requests were checked at all.
    const checked = responses.filter(r => r.status === 401 || r.headers.get('retry-after') === null).length;
    assert.ok(checked <= MAX_FAILED_ATTEMPTS, `${checked} passwords checked`);
  });
});

test('the right password still gets in after a few wrong ones, and clears the count', async () => {
  await withEnvironment(async () => {
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i += 1) assert.equal((await POST(login(`wrong-${i}`))).status, 401);
    const ok = await POST(login(PASSWORD));
    assert.equal(ok.status, 200);
    assert.ok(ok.headers.get('set-cookie')?.includes('visionai'), 'a session cookie is set');
    assert.equal((await POST(login('wrong-again'))).status, 401, 'the budget starts over after a success');
  });
});
