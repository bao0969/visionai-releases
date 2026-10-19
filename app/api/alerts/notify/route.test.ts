import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { closeSharedRateLimitStoreForTests } from '../../../../lib/http/shared-rate-limit-store.ts';
import { POST } from './route.ts';

function notify(session: string, key: string) {
  const body = JSON.stringify({ label: 'Cầm dao', level: 'danger', time: '08:00:00' });
  return new NextRequest('http://localhost/api/alerts/notify', {
    method: 'POST',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)), cookie: `${SESSION_COOKIE}=${session}`, 'idempotency-key': key }),
    body,
  });
}

test('Telegram failures are not reported as success, and a retried alert is sent once', async () => {
  const keys = ['VISIONAI_SESSION_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'VISIONAI_AUTH_DB', 'VERCEL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  process.env.VISIONAI_SESSION_SECRET = 'notify-route-test-session-secret-value';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.TELEGRAM_CHAT_ID = '1';
  process.env.VISIONAI_AUTH_DB = ':memory:';
  delete process.env.VERCEL;
  closeSharedRateLimitStoreForTests();
  let telegramUp = false;
  let sent = 0;
  globalThis.fetch = (async () => {
    if (!telegramUp) throw new TypeError('fetch failed');
    sent += 1;
    return new Response('{"ok":true}', { status: 200 });
  }) as typeof fetch;
  try {
    const session = await createSessionToken();
    const down = await POST(notify(session, 'evt_a'));
    assert.equal(down.status, 503, 'a network failure is retryable, not 200');
    assert.equal((await down.json() as { sent: boolean }).sent, false);
    telegramUp = true;
    const retried = await POST(notify(session, 'evt_a'));
    assert.equal(retried.status, 200);
    const again = await POST(notify(session, 'evt_a'));
    assert.equal(again.status, 200);
    assert.equal((await again.json() as { duplicate?: boolean }).duplicate, true);
    assert.equal(sent, 1, 'the browser retry with the same key did not send a second message');
    await POST(notify(session, 'evt_b'));
    assert.equal(sent, 2, 'another alert is sent');
  } finally {
    globalThis.fetch = realFetch;
    closeSharedRateLimitStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
